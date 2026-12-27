// Lockdown Mode — OS-level app blocker for Windows.
//
// ARCHITECTURE:
// - A background thread polls GetForegroundWindow() every 500ms
// - When a restricted app is detected, emits bounding-box coordinates
//   so the React layer can position a block-overlay window on top of it
// - Self-lockout safeguard: our own process windows are NEVER blocked
// - No strikes or notifications — purely a visual/physical block
//
// COMMANDS:
// - start_lockdown_monitor(blocklist)   → spawns polling thread
// - stop_lockdown_monitor()             → kills polling thread
// - update_lockdown_blocklist()         → hot-swap blocklist without restart

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager};

// ─── Shared State ────────────────────────────────────────────────

struct BlockedPidEntry {
    pid: u32,
    exe_name: String,
    matched_rule: String,
}

struct BlockedHwndEntry {
    hwnd: isize,
    pid: u32,
    matched_rule: String,
}

static LOCKDOWN_RUNNING: AtomicBool = AtomicBool::new(false);
static POLLING_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static BLOCKLIST: Mutex<Vec<String>> = Mutex::new(Vec::new());
static END_TIME: Mutex<Option<Instant>> = Mutex::new(None);
static BLOCKED_PIDS: Mutex<Vec<BlockedPidEntry>> = Mutex::new(Vec::new());
static BLOCKED_HWNDS: Mutex<Vec<BlockedHwndEntry>> = Mutex::new(Vec::new());
static TAB_CLOSE_SUPPRESSION_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
static POLLING_THREAD: Mutex<Option<thread::JoinHandle<()>>> = Mutex::new(None);
static MONITOR_LIFECYCLE_LOCK: Mutex<()> = Mutex::new(());
static POLL_WAKE_LOCK: Mutex<()> = Mutex::new(());
static POLL_WAKE_CV: Condvar = Condvar::new();

// ─── Event payloads ──────────────────────────────────────────────

#[derive(Clone, Serialize)]
pub struct BlockPayload {
    pub app_title: String,
    pub matched_rule: String,
    pub pid: u32,
    pub hwnd: isize,
    pub is_browser: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Serialize)]
pub struct UnblockPayload {}

// ─── Windows implementation ──────────────────────────────────────

#[cfg(target_os = "windows")]
mod platform {
    use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, HWND, LPARAM, RECT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, GetWindowRect,
        SendMessageTimeoutW, WM_GETTEXT, SMTO_ABORTIFHUNG, SMTO_NORMAL,
    };
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
        PROCESS_NAME_WIN32,
    };
    use windows::core::PWSTR;

    pub struct ForegroundInfo {
        pub exe_name: String,
        pub title: String,
        pub pid: u32,
        pub hwnd: isize,
        pub x: i32,
        pub y: i32,
        pub width: i32,
        pub height: i32,
    }

    unsafe fn query_exe_name_from_handle(handle: windows::Win32::Foundation::HANDLE) -> Option<String> {
        let mut buf_len: usize = 1024;
        const MAX_BUF_LEN: usize = 32_768;

        loop {
            let mut exe_buf = vec![0u16; buf_len];
            let mut exe_len = exe_buf.len() as u32;
            match QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(exe_buf.as_mut_ptr()),
                &mut exe_len,
            ) {
                Ok(()) => {
                    let full_path = String::from_utf16_lossy(&exe_buf[..exe_len as usize]);
                    let exe_name = match full_path.rfind('\\') {
                        Some(idx) => full_path[idx + 1..].to_string(),
                        None => full_path,
                    };
                    return if exe_name.is_empty() {
                        None
                    } else {
                        Some(exe_name)
                    };
                }
                Err(e) if e.code().0 as u32 == ERROR_INSUFFICIENT_BUFFER.0 && buf_len < MAX_BUF_LEN => {
                    buf_len = (buf_len * 2).min(MAX_BUF_LEN);
                }
                Err(_) => return None,
            }
        }
    }

    pub fn get_foreground_info() -> Option<ForegroundInfo> {
        unsafe {
            let hwnd: HWND = GetForegroundWindow();
            if hwnd.0.is_null() {
                return None;
            }

            // Safe title fetch with 50ms timeout
            let mut title_buf = [0u16; 512];
            let mut result_len: usize = 0;
            let res = SendMessageTimeoutW(
                hwnd,
                WM_GETTEXT,
                WPARAM(title_buf.len()),
                LPARAM(title_buf.as_mut_ptr() as isize),
                SMTO_ABORTIFHUNG | SMTO_NORMAL,
                50,
                Some(&mut result_len),
            );
            let title = if res.0 != 0 && result_len > 0 {
                let len = std::cmp::min(result_len, title_buf.len() - 1);
                String::from_utf16_lossy(&title_buf[..len])
            } else {
                // Fallback to GetWindowTextW
                let mut fallback_buf = [0u16; 512];
                let len = GetWindowTextW(hwnd, &mut fallback_buf);
                if len == 0 {
                    String::new()
                } else {
                    String::from_utf16_lossy(&fallback_buf[..len as usize])
                }
            };

            // Get PID
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));

            // Get exe name
            let exe_name = get_exe_name_by_pid(pid).unwrap_or_default();

            // Get window bounding box via DWM extended bounds to ignore drop shadows, fall back to GetWindowRect
            let mut rect = RECT::default();
            let (x, y, width, height) = if DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut rect as *mut _ as *mut std::ffi::c_void,
                std::mem::size_of::<RECT>() as u32,
            ).is_ok() {
                (
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                )
            } else if GetWindowRect(hwnd, &mut rect).is_ok() {
                (
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                )
            } else {
                (0, 0, 800, 600)
            };

            if title.is_empty() && exe_name.is_empty() {
                None
            } else {
                Some(ForegroundInfo {
                    exe_name,
                    title,
                    pid,
                    hwnd: hwnd.0 as isize,
                    x,
                    y,
                    width,
                    height,
                })
            }
        }
    }

    pub fn get_exe_name_by_pid(pid: u32) -> Option<String> {
        unsafe {
            if pid == 0 {
                return None;
            }
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let exe_name = query_exe_name_from_handle(handle);
            let _ = CloseHandle(handle);
            exe_name
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    pub struct ForegroundInfo {
        pub exe_name: String,
        pub title: String,
        pub pid: u32,
        pub hwnd: isize,
        pub x: i32,
        pub y: i32,
        pub width: i32,
        pub height: i32,
    }

    pub fn get_foreground_info() -> Option<ForegroundInfo> {
        None
    }

    pub fn get_exe_name_by_pid(_pid: u32) -> Option<String> {
        None
    }
}

// ─── Self-lockout safeguard (UNBREAKABLE) ────────────────────────
// The app must NEVER be able to lock itself down.

fn is_own_window(info: &platform::ForegroundInfo) -> bool {
    info.pid == std::process::id()
}

/// Returns true for critical Windows OS processes that lockdown must never terminate.
fn is_critical_system_process(exe_name: &str) -> bool {
    let lower = exe_name.to_lowercase();
    matches!(
        lower.as_str(),
        "explorer.exe"
            | "dwm.exe"
            | "csrss.exe"
            | "winlogon.exe"
            | "lsass.exe"
            | "services.exe"
            | "smss.exe"
            | "svchost.exe"
            | "system"
            | "wininit.exe"
    )
}

/// Returns true for Windows UWP / Store / PWA host processes.
pub fn is_uwp_or_pwa_host(exe_name: &str) -> bool {
    let lower = exe_name.to_lowercase();
    matches!(
        lower.as_str(),
        "applicationframehost.exe"
            | "wwahost.exe"
            | "chrome_proxy.exe"
            | "msedge_proxy.exe"
            | "brave_proxy.exe"
    )
}

/// Returns true for Chromium PWA proxy executables that host browser tabs/apps.
pub fn is_pwa_proxy_process(exe_name: &str) -> bool {
    let lower = exe_name.to_lowercase();
    matches!(
        lower.as_str(),
        "chrome_proxy.exe" | "msedge_proxy.exe" | "brave_proxy.exe"
    )
}

/// Returns true if `needle` appears in `haystack` bounded by non-alphanumeric chars (or edges).
fn contains_rule_boundary(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let bytes = haystack.as_bytes();
    let mut search_from = 0;
    while let Some(rel_idx) = haystack[search_from..].find(needle) {
        let start = search_from + rel_idx;
        let end = start + needle.len();
        let left_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        // Advance safely by one UTF-8 character
        if let Some(ch) = haystack[start..].chars().next() {
            search_from = start + ch.len_utf8();
        } else {
            break;
        }
    }
    false
}

/// Matches a normalized app executable stem against a plain keyword rule (e.g. `instagram.exe` == `"instagram"`).
fn matches_app_stem(exe_lower: &str, rule: &str) -> bool {
    let stem = exe_lower.strip_suffix(".exe").unwrap_or(exe_lower);
    let norm_stem: String = stem.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let norm_rule: String = rule.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    norm_rule.len() >= 3 && norm_stem == norm_rule
}

/// Matches a UWP app window title strictly at the start (e.g. `"Instagram"` or `"Instagram - Messages"`).
fn matches_uwp_title(title_lower: &str, rule: &str) -> bool {
    let trimmed = title_lower.trim();
    if trimmed == rule {
        return true;
    }
    if let Some(rest) = trimmed.strip_prefix(rule) {
        return rest
            .chars()
            .next()
            .map(|c| !c.is_ascii_alphanumeric())
            .unwrap_or(true);
    }
    false
}

/// Context-aware blocklist matcher:
/// - Exact `.exe` rules match only the foreground executable.
/// - Plain keyword/site rules (e.g. `"instagram"`, `"youtube"`) match:
///   1) Browser / PWA tab titles (on word/symbol boundaries),
///   2) Windows UWP app hosts (e.g. Store Instagram app via `applicationframehost.exe`) strictly by title prefix,
///   3) Standalone native executables whose normalized stem equals the rule (e.g. `instagram.exe`).
/// They NEVER match random desktop apps (AntiGravity, VS Code, Explorer, Terminal, etc.) merely for mentioning the word in a title.
pub fn matches_blocklist_rule(exe_lower: &str, title_lower: &str, rule: &str) -> bool {
    if rule.ends_with(".exe") {
        exe_lower == rule
    } else if is_browser_process(exe_lower) || is_pwa_proxy_process(exe_lower) {
        contains_rule_boundary(title_lower, rule)
    } else if is_uwp_or_pwa_host(exe_lower) {
        matches_uwp_title(title_lower, rule)
    } else {
        matches_app_stem(exe_lower, rule)
    }
}

/// Returns true if the executable name matches any known web browser.
pub fn is_browser_process(exe_name: &str) -> bool {
    let lower = exe_name.to_lowercase();
    matches!(
        lower.as_str(),
        "chrome.exe"
            | "msedge.exe"
            | "opera.exe"
            | "operagx.exe"
            | "brave.exe"
            | "firefox.exe"
            | "vivaldi.exe"
            | "arc.exe"
            | "zen.exe"
            | "waterfox.exe"
            | "librewolf.exe"
            | "floorp.exe"
            | "tor.exe"
            | "chromium.exe"
            | "yandex.exe"
            | "safari.exe"
            | "sidekick.exe"
            | "whale.exe"
            | "maxthon.exe"
            | "thorium.exe"
    )
}

// ─── Blocklist Sanitization & Overlay Window Management ──────────

fn sanitize_blocklist(blocklist: Vec<String>) -> Vec<String> {
    const MAX_RULES: usize = 500;
    const MAX_RULE_LEN: usize = 128;

    blocklist
        .into_iter()
        .take(MAX_RULES)
        .filter_map(|s| {
            let trimmed = s.trim().to_lowercase();
            if trimmed.is_empty() || trimmed.len() > MAX_RULE_LEN {
                return None;
            }
            // Strip any control characters
            let clean: String = trimmed.chars().filter(|c| !c.is_control()).collect();
            if clean.is_empty() {
                return None;
            }
            // Self-lockout safeguard: never block own executables or window titles
            if clean == "w"
                || clean == "w.exe"
                || clean == "w-app"
                || clean == "w-app.exe"
                || clean == "w_hidden_owner"
                || clean.contains("antigravity")
            {
                return None;
            }
            Some(clean)
        })
        .collect()
}

fn ensure_block_overlay_window(app: &tauri::AppHandle) -> Result<(), String> {
    if app.get_webview_window("block-overlay").is_some() {
        return Ok(());
    }

    tauri::WebviewWindowBuilder::new(
        app,
        "block-overlay",
        tauri::WebviewUrl::App("/block-overlay".into()),
    )
    .title("")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .visible(false)
    .skip_taskbar(true)
    .resizable(false)
    .always_on_top(true)
    .focused(false)
    .closable(false)
    .build()
    .map(|_| ())
    .map_err(|e| format!("Failed to create block-overlay window: {e}"))
}

fn hide_block_overlay_window(app: &tauri::AppHandle) {
    if let Some(overlay) = app.get_webview_window("block-overlay") {
        let _ = overlay.hide();
    }
}

fn is_block_overlay_hwnd(app: &tauri::AppHandle, hwnd: isize) -> bool {
    #[cfg(target_os = "windows")]
    if hwnd != 0 {
        if let Some(overlay) = app.get_webview_window("block-overlay") {
            if let Ok(overlay_hwnd) = overlay.hwnd() {
                return overlay_hwnd.0 as isize == hwnd;
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, hwnd);
    false
}

fn wait_for_next_poll(my_generation: u64, duration: Duration) {
    if let Ok(guard) = POLL_WAKE_LOCK.lock() {
        if !LOCKDOWN_RUNNING.load(Ordering::SeqCst)
            || POLLING_GENERATION.load(Ordering::SeqCst) != my_generation
        {
            return;
        }
        let _ = POLL_WAKE_CV.wait_timeout(guard, duration);
    } else {
        thread::sleep(Duration::from_millis(50));
    }
}

// ─── Polling thread ──────────────────────────────────────────────

#[derive(PartialEq, Eq)]
struct EmittedBlockSnapshot {
    hwnd: isize,
    pid: u32,
    rule: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

fn start_polling(app_handle: tauri::AppHandle) -> Result<(), String> {
    LOCKDOWN_RUNNING.store(true, Ordering::SeqCst);
    let my_generation = POLLING_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;

    if let Ok(guard) = BLOCKLIST.lock() {
        eprintln!(
            "[lockdown] Polling started (gen={}) with {} rules: {:?}",
            my_generation,
            guard.len(),
            *guard
        );
    }

    let spawn_result = thread::Builder::new()
        .name("lockdown-polling".to_string())
        .spawn(move || {
            let mut currently_blocking: Option<String> = None;
            let mut last_emitted: Option<(EmittedBlockSnapshot, Instant)> = None;
            let mut tick_count: u64 = 0;

            while LOCKDOWN_RUNNING.load(Ordering::SeqCst)
                && POLLING_GENERATION.load(Ordering::SeqCst) == my_generation
            {
                tick_count += 1;

                // Check if timer expired
                let expired = {
                    if let Ok(guard) = END_TIME.lock() {
                        if let Some(end) = *guard {
                            Instant::now() >= end
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };

                if expired {
                    eprintln!("[lockdown] Timer expired in Rust thread. Hiding overlay and stopping monitor.");
                    let _ = clear_monitor_state();
                    LOCKDOWN_RUNNING.store(false, Ordering::SeqCst);
                    let _ = app_handle.emit("lockdown-expired", ());
                    let _ = app_handle.emit("lockdown-unblock", UnblockPayload {});
                    hide_block_overlay_window(&app_handle);
                    break;
                }

                // Check if we are in tab-close suppression window
                let in_tab_suppression = {
                    if let Ok(guard) = TAB_CLOSE_SUPPRESSION_UNTIL.lock() {
                        if let Some(until) = *guard {
                            Instant::now() < until
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };

                if in_tab_suppression {
                    if currently_blocking.is_some() {
                        eprintln!("[lockdown] Tab close suppression active — lifting block overlay");
                        currently_blocking = None;
                        last_emitted = None;
                        hide_block_overlay_window(&app_handle);
                        let _ = app_handle.emit("lockdown-unblock", UnblockPayload {});
                    }
                    wait_for_next_poll(my_generation, Duration::from_millis(150));
                    continue;
                }

                if let Some(info) = platform::get_foreground_info() {
                    // Diagnostic logging every ~10 seconds
                    if tick_count % 20 == 1 {
                        eprintln!(
                            "[lockdown] tick #{} — foreground: [{}] \"{}\" (pid={})",
                            tick_count, info.exe_name, info.title, info.pid
                        );
                    }

                    // ── SELF-LOCKOUT SAFEGUARD ── NEVER block our own windows
                    if is_own_window(&info) {
                        if !is_block_overlay_hwnd(&app_handle, info.hwnd) && currently_blocking.is_some() {
                            eprintln!("[lockdown] UNBLOCK: W window focused — hiding overlay");
                            currently_blocking = None;
                            last_emitted = None;
                            hide_block_overlay_window(&app_handle);
                            let _ = app_handle.emit("lockdown-unblock", UnblockPayload {});
                        }
                        wait_for_next_poll(my_generation, Duration::from_millis(500));
                        continue;
                    }

                    let title_lower = info.title.to_lowercase();
                    let exe_lower = info.exe_name.to_lowercase();

                    // Check blocklist using context-aware matching (prevents false blocks in IDEs/AntiGravity/etc.)
                    let matched_rule = {
                        if let Ok(guard) = BLOCKLIST.lock() {
                            guard
                                .iter()
                                .find(|rule| matches_blocklist_rule(&exe_lower, &title_lower, rule.as_str()))
                                .cloned()
                        } else {
                            None
                        }
                    };

                    if let Some(rule) = matched_rule {
                        let is_browser = (is_browser_process(&info.exe_name)
                            || is_pwa_proxy_process(&info.exe_name))
                            && !rule.ends_with(".exe");
                        let display_name = if rule.ends_with(".exe") {
                            info.exe_name.clone()
                        } else {
                            info.title.clone()
                        };

                        if currently_blocking.as_ref() != Some(&rule) {
                            eprintln!(
                                "[lockdown] BLOCK: \"{}\" matched rule \"{}\" (is_browser={})",
                                display_name, rule, is_browser
                            );
                        }

                        currently_blocking = Some(rule.clone());

                        let snapshot = EmittedBlockSnapshot {
                            hwnd: info.hwnd,
                            pid: info.pid,
                            rule: rule.clone(),
                            x: info.x,
                            y: info.y,
                            width: info.width,
                            height: info.height,
                        };

                        let overlay_visible = app_handle
                            .get_webview_window("block-overlay")
                            .and_then(|w| w.is_visible().ok())
                            .unwrap_or(false);

                        let should_emit = match &last_emitted {
                            Some((prev, emitted_at)) => {
                                *prev != snapshot
                                    || (!overlay_visible && emitted_at.elapsed() >= Duration::from_millis(1200))
                            }
                            None => true,
                        };

                        if should_emit {
                            let payload = BlockPayload {
                                app_title: display_name,
                                matched_rule: rule.clone(),
                                pid: info.pid,
                                hwnd: info.hwnd,
                                is_browser,
                                x: info.x,
                                y: info.y,
                                width: info.width,
                                height: info.height,
                            };

                            if let Ok(mut pids) = BLOCKED_PIDS.lock() {
                                if let Some(existing) = pids.iter_mut().find(|e| e.pid == info.pid) {
                                    existing.exe_name = exe_lower.clone();
                                    existing.matched_rule = rule.clone();
                                } else {
                                    pids.push(BlockedPidEntry {
                                        pid: info.pid,
                                        exe_name: exe_lower.clone(),
                                        matched_rule: rule.clone(),
                                    });
                                    if pids.len() > 50 {
                                        pids.remove(0);
                                    }
                                }
                            }

                            if info.hwnd != 0 {
                                if let Ok(mut hwnds) = BLOCKED_HWNDS.lock() {
                                    if let Some(existing) = hwnds.iter_mut().find(|e| e.hwnd == info.hwnd) {
                                        existing.pid = info.pid;
                                        existing.matched_rule = rule.clone();
                                    } else {
                                        hwnds.push(BlockedHwndEntry {
                                            hwnd: info.hwnd,
                                            pid: info.pid,
                                            matched_rule: rule.clone(),
                                        });
                                        if hwnds.len() > 50 {
                                            hwnds.remove(0);
                                        }
                                    }
                                }
                            }

                            let _ = app_handle.emit("lockdown-block", payload);
                            last_emitted = Some((snapshot, Instant::now()));
                        }
                    } else {
                        // Non-blocked, non-self window has focus
                        if currently_blocking.is_some() {
                            eprintln!("[lockdown] UNBLOCK: blocked app lost focus");
                            currently_blocking = None;
                            last_emitted = None;
                            hide_block_overlay_window(&app_handle);
                            let _ = app_handle.emit("lockdown-unblock", UnblockPayload {});
                        }
                    }
                } else if currently_blocking.is_some() {
                    // Workstation lock or transient desktop with no foreground window — lift overlay
                    eprintln!("[lockdown] UNBLOCK: no foreground window");
                    currently_blocking = None;
                    last_emitted = None;
                    hide_block_overlay_window(&app_handle);
                    let _ = app_handle.emit("lockdown-unblock", UnblockPayload {});
                }

                // Poll every 500ms (interruptible immediately on stop/update)
                wait_for_next_poll(my_generation, Duration::from_millis(500));
            }

            // Emit unblock when stopping
            if currently_blocking.is_some() {
                hide_block_overlay_window(&app_handle);
                let _ = app_handle.emit("lockdown-unblock", UnblockPayload {});
            }
            eprintln!("[lockdown] Polling thread stopped for gen {}", my_generation);
        });

    let handle = match spawn_result {
        Ok(h) => h,
        Err(e) => {
            LOCKDOWN_RUNNING.store(false, Ordering::SeqCst);
            POLL_WAKE_CV.notify_all();
            return Err(format!("Failed to spawn polling thread: {}", e));
        }
    };

    if let Ok(mut guard) = POLLING_THREAD.lock() {
        *guard = Some(handle);
    }
    Ok(())
}

fn stop_polling() {
    {
        let _wake_guard = POLL_WAKE_LOCK.lock();
        LOCKDOWN_RUNNING.store(false, Ordering::SeqCst);
        POLLING_GENERATION.fetch_add(1, Ordering::SeqCst);
        POLL_WAKE_CV.notify_all();
    }

    let handle = {
        if let Ok(mut guard) = POLLING_THREAD.lock() {
            guard.take()
        } else {
            None
        }
    };

    if let Some(h) = handle {
        eprintln!("[lockdown] Waiting for polling thread to exit...");
        let _ = h.join();
        eprintln!("[lockdown] Polling thread joined successfully");
    } else {
        eprintln!("[lockdown] No polling thread to join");
    }
}

// ─── Tauri Commands ──────────────────────────────────────────────

fn reset_tracking_state() -> Result<(), String> {
    {
        let mut pids = BLOCKED_PIDS
            .lock()
            .map_err(|_| "BLOCKED_PIDS mutex is poisoned".to_string())?;
        pids.clear();
    }
    {
        let mut hwnds = BLOCKED_HWNDS
            .lock()
            .map_err(|_| "BLOCKED_HWNDS mutex is poisoned".to_string())?;
        hwnds.clear();
    }
    if let Ok(mut sup_guard) = TAB_CLOSE_SUPPRESSION_UNTIL.lock() {
        *sup_guard = None;
    }
    Ok(())
}

fn prepare_monitor_start(blocklist: Vec<String>, remaining_secs: Option<u64>) -> Result<(), String> {
    let sanitized = sanitize_blocklist(blocklist);
    {
        let mut guard = BLOCKLIST
            .lock()
            .map_err(|_| "BLOCKLIST mutex is poisoned".to_string())?;
        *guard = sanitized;
    }
    reset_tracking_state()?;
    {
        let mut end_guard = END_TIME
            .lock()
            .map_err(|_| "END_TIME mutex is poisoned".to_string())?;
        *end_guard = remaining_secs.map(|secs| {
            let clamped = std::cmp::min(secs, 86_400);
            Instant::now() + Duration::from_secs(clamped)
        });
    }
    Ok(())
}

fn clear_monitor_state() -> Result<(), String> {
    {
        let mut end_guard = END_TIME
            .lock()
            .map_err(|_| "END_TIME mutex is poisoned".to_string())?;
        *end_guard = None;
    }
    reset_tracking_state()
}

#[tauri::command]
pub async fn start_lockdown_monitor(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    blocklist: Vec<String>,
    remaining_secs: Option<u64>,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main"])?;
    eprintln!(
        "[lockdown] start_lockdown_monitor called with {} items (remaining: {:?}s)",
        blocklist.len(),
        remaining_secs
    );

    tauri::async_runtime::spawn_blocking(move || {
        let _lifecycle = MONITOR_LIFECYCLE_LOCK
            .lock()
            .map_err(|_| "MONITOR_LIFECYCLE_LOCK mutex is poisoned".to_string())?;
        stop_polling();
        prepare_monitor_start(blocklist, remaining_secs)?;
        ensure_block_overlay_window(&app)?;
        start_polling(app)
    })
    .await
    .map_err(|e| format!("Failed to start lockdown monitor: {e}"))?
}

#[tauri::command]
pub async fn stop_lockdown_monitor(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main"])?;
    eprintln!("[lockdown] stop_lockdown_monitor called");

    let app_for_stop = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lifecycle = MONITOR_LIFECYCLE_LOCK
            .lock()
            .map_err(|_| "MONITOR_LIFECYCLE_LOCK mutex is poisoned".to_string())?;
        clear_monitor_state()?;
        stop_polling();
        hide_block_overlay_window(&app_for_stop);
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("Failed to stop polling thread: {e}"))??;

    let _ = app.emit("lockdown-unblock", UnblockPayload {});
    Ok(())
}

#[tauri::command]
pub fn update_lockdown_blocklist(
    window: tauri::WebviewWindow,
    blocklist: Vec<String>,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main"])?;
    eprintln!(
        "[lockdown] update_lockdown_blocklist called with {} items",
        blocklist.len()
    );

    let sanitized = sanitize_blocklist(blocklist);
    {
        let mut guard = BLOCKLIST
            .lock()
            .map_err(|_| "BLOCKLIST mutex is poisoned".to_string())?;
        *guard = sanitized.clone();
    }

    if let Ok(mut pids) = BLOCKED_PIDS.lock() {
        pids.retain(|entry| sanitized.contains(&entry.matched_rule));
    }
    if let Ok(mut hwnds) = BLOCKED_HWNDS.lock() {
        hwnds.retain(|entry| sanitized.contains(&entry.matched_rule));
    }

    POLL_WAKE_CV.notify_all();
    Ok(())
}

#[tauri::command]
pub fn update_lockdown_remaining(
    window: tauri::WebviewWindow,
    remaining_secs: Option<u64>,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main"])?;
    eprintln!("[lockdown] update_lockdown_remaining called: {:?}", remaining_secs);
    let mut end_guard = END_TIME.lock().map_err(|_| "END_TIME mutex is poisoned".to_string())?;
    if let Some(secs) = remaining_secs {
        // Enforce maximum lockdown interval to prevent timestamp overflow (max 24 hours)
        let clamped = std::cmp::min(secs, 86_400);
        *end_guard = Some(Instant::now() + Duration::from_secs(clamped));
    } else {
        *end_guard = None;
    }
    Ok(())
}

/// Debug command: fires a fake lockdown-block event to test the overlay pipeline.
#[tauri::command]
pub fn test_lockdown_block(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    #[cfg(not(debug_assertions))]
    {
        let _ = (&window, &app);
        return Err("Debug lockdown test command is disabled in release builds".to_string());
    }
    #[cfg(debug_assertions)]
    {
        crate::require_window_label(&window, &["main"])?;
        eprintln!("[lockdown] test_lockdown_block — firing fake event");

        // Safety check: only allow test when lockdown is active
        let active = LOCKDOWN_RUNNING.load(Ordering::SeqCst);
        if !active {
            return Err("Lockdown is not active. Test event ignored.".to_string());
        }

        let payload = BlockPayload {
            app_title: "TEST APP".to_string(),
            matched_rule: "test".to_string(),
            pid: 0,
            hwnd: 0,
            is_browser: false,
            x: 100,
            y: 100,
            width: 800,
            height: 600,
        };
        app.emit("lockdown-block", payload)
            .map_err(|e| format!("emit failed: {}", e))?;
        eprintln!("[lockdown] test_lockdown_block — event emitted OK");
        Ok(())
    }
}

/// Close only the active tab of a blocked browser window using synthesized Ctrl+W keystroke.
#[tauri::command]
pub async fn close_blocked_tab(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    hwnd: isize,
    pid: u32,
) -> Result<(), String> {
    crate::require_window_label(&window, &["block-overlay"])?;
    if !LOCKDOWN_RUNNING.load(Ordering::SeqCst) {
        return Err("Lockdown monitor is not active".to_string());
    }

    let own_pid = std::process::id();
    if hwnd == 0 || pid == 0 || pid == own_pid {
        return Err("Invalid blocked tab target".to_string());
    }

    let blocked_pid_rule = {
        let pids = BLOCKED_PIDS
            .lock()
            .map_err(|_| "BLOCKED_PIDS mutex is poisoned".to_string())?;
        pids.iter().find(|e| e.pid == pid).map(|e| (e.exe_name.clone(), e.matched_rule.clone()))
    };
    let Some((recorded_exe, pid_rule)) = blocked_pid_rule else {
        crate::security_audit::record(
            Some(&app),
            "HIGH",
            "LOCKDOWN_IPC_DENIED",
            window.label(),
            "close_blocked_tab_pid_not_blocked",
        );
        return Err("PID is not in the blocked list".to_string());
    };

    let blocked_hwnd_rule = {
        let hwnds = BLOCKED_HWNDS
            .lock()
            .map_err(|_| "BLOCKED_HWNDS mutex is poisoned".to_string())?;
        hwnds
            .iter()
            .find(|e| e.hwnd == hwnd && e.pid == pid)
            .map(|e| e.matched_rule.clone())
    };
    let Some(hwnd_rule) = blocked_hwnd_rule else {
        crate::security_audit::record(
            Some(&app),
            "HIGH",
            "LOCKDOWN_IPC_DENIED",
            window.label(),
            "close_blocked_tab_hwnd_not_blocked",
        );
        return Err("Window handle is not in the blocked list".to_string());
    };

    // Verify rule is still active before hiding overlay or synthesizing input
    {
        let blocklist = BLOCKLIST
            .lock()
            .map_err(|_| "BLOCKLIST mutex is poisoned".to_string())?;
        if !blocklist.contains(&pid_rule) || !blocklist.contains(&hwnd_rule) {
            return Err("Blocked rule is no longer active".to_string());
        }
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsWindow};

        match platform::get_exe_name_by_pid(pid) {
            Some(exe) => {
                let exe_lower = exe.to_lowercase();
                if !is_browser_process(&exe_lower) && !is_pwa_proxy_process(&exe_lower) {
                    return Err("Target PID is no longer an active browser process".to_string());
                }
                if recorded_exe.is_empty() || exe_lower != recorded_exe {
                    return Err("Target PID executable changed since detection".to_string());
                }
            }
            None => return Err("Target PID is no longer an active browser process".to_string()),
        }

        let target_hwnd = HWND(hwnd as *mut _);
        unsafe {
            if !IsWindow(target_hwnd).as_bool() {
                return Err("Target window is no longer valid".to_string());
            }
            let mut actual_pid: u32 = 0;
            GetWindowThreadProcessId(target_hwnd, Some(&mut actual_pid));
            if actual_pid != pid {
                crate::security_audit::record(
                    Some(&app),
                    "HIGH",
                    "LOCKDOWN_PID_MISMATCH",
                    window.label(),
                    "close_blocked_tab_hwnd_pid_mismatch",
                );
                return Err("Window handle PID does not match blocked PID".to_string());
            }
        }

        eprintln!("[lockdown] close_blocked_tab called for HWND {:X}, PID {}", hwnd, pid);

        // 1. Activate tab-close suppression for 2.5 seconds only after caller and target are verified
        if let Ok(mut guard) = TAB_CLOSE_SUPPRESSION_UNTIL.lock() {
            *guard = Some(std::time::Instant::now() + Duration::from_millis(2500));
        }

        // 2. Hide overlay window immediately and emit lockdown-unblock
        if let Some(overlay) = app.get_webview_window("block-overlay") {
            let _ = overlay.hide();
        }
        let _ = app.emit("lockdown-unblock", UnblockPayload {});

        let app_for_task = app.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{
                GetForegroundWindow, GetWindowThreadProcessId, IsWindow, SetForegroundWindow,
            };
            use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
            use windows::Win32::UI::Input::KeyboardAndMouse::{
                GetAsyncKeyState, SendInput, SetFocus, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
                KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU,
                VK_RWIN, VK_SHIFT,
            };

            let clear_suppression = || {
                if let Ok(mut guard) = TAB_CLOSE_SUPPRESSION_UNTIL.lock() {
                    *guard = None;
                }
            };

            if !LOCKDOWN_RUNNING.load(Ordering::SeqCst) {
                clear_suppression();
                return Err("Lockdown monitor is no longer active".to_string());
            }

            let target_hwnd = HWND(hwnd as *mut _);

            unsafe {
                if !IsWindow(target_hwnd).as_bool() {
                    clear_suppression();
                    return Err("Target window is no longer valid".to_string());
                }
                let mut actual_pid: u32 = 0;
                GetWindowThreadProcessId(target_hwnd, Some(&mut actual_pid));
                if actual_pid != pid {
                    clear_suppression();
                    return Err("Window handle PID changed before tab close".to_string());
                }

                // Bring target window to foreground so the keystroke hits the active tab
                let current_tid = GetCurrentThreadId();
                let target_tid = GetWindowThreadProcessId(target_hwnd, None);

                if target_tid != 0 && target_tid != current_tid {
                    let _ = AttachThreadInput(current_tid, target_tid, true);
                    let _ = SetForegroundWindow(target_hwnd);
                    let _ = SetFocus(target_hwnd);
                    let _ = AttachThreadInput(current_tid, target_tid, false);
                } else {
                    let _ = SetForegroundWindow(target_hwnd);
                    let _ = SetFocus(target_hwnd);
                }

                // Small delay to let OS process focus switch
                thread::sleep(Duration::from_millis(50));

                if !IsWindow(target_hwnd).as_bool() || GetForegroundWindow() != target_hwnd {
                    clear_suppression();
                    return Err("Target browser window did not retain foreground focus".to_string());
                }

                // Abort if Shift/Alt/Win modifiers are held down (avoid Ctrl+Shift+W closing entire browser!)
                let shift_held = GetAsyncKeyState(VK_SHIFT.0 as i32) < 0;
                let alt_held = GetAsyncKeyState(VK_MENU.0 as i32) < 0;
                let win_held = GetAsyncKeyState(VK_LWIN.0 as i32) < 0
                    || GetAsyncKeyState(VK_RWIN.0 as i32) < 0;
                if shift_held || alt_held || win_held {
                    clear_suppression();
                    return Err("Modifier key held down; aborted tab close to avoid unintended shortcut".to_string());
                }

                // Synthesize Ctrl + W ('W' virtual key code is 0x57) with spaced events
                let vk_w = VIRTUAL_KEY(0x57);

                let ctrl_down = [INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_CONTROL,
                            wScan: 0,
                            dwFlags: KEYBD_EVENT_FLAGS(0),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                }];

                let w_down = [INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk_w,
                            wScan: 0,
                            dwFlags: KEYBD_EVENT_FLAGS(0),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                }];

                let w_up = [INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk_w,
                            wScan: 0,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                }];

                let ctrl_up = [INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_CONTROL,
                            wScan: 0,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                }];

                let input_size = std::mem::size_of::<INPUT>() as i32;
                let s1 = SendInput(&ctrl_down, input_size);
                if s1 != 1 {
                    clear_suppression();
                    return Err("SendInput failed to press Ctrl".to_string());
                }

                thread::sleep(Duration::from_millis(20));
                let s2 = if GetForegroundWindow() == target_hwnd {
                    SendInput(&w_down, input_size)
                } else {
                    0
                };
                thread::sleep(Duration::from_millis(30));
                let s3 = if s2 == 1 {
                    SendInput(&w_up, input_size)
                } else {
                    0
                };
                thread::sleep(Duration::from_millis(20));
                let s4 = SendInput(&ctrl_up, input_size);

                if s2 != 1 || s3 != 1 || s4 != 1 {
                    clear_suppression();
                    return Err(format!(
                        "SendInput did not dispatch full Ctrl+W sequence (sent: {s1},{s2},{s3},{s4})"
                    ));
                }

                eprintln!("[lockdown] Dispatched Ctrl+W key sequence to HWND {:X}", hwnd);

                // Wait for window title to transition away from blocked rule (up to 800ms)
                for _ in 0..16 {
                    thread::sleep(Duration::from_millis(50));
                    if !LOCKDOWN_RUNNING.load(Ordering::SeqCst) || !IsWindow(target_hwnd).as_bool() {
                        break;
                    }
                    if let Some(info) = platform::get_foreground_info() {
                        let title_lower = info.title.to_lowercase();
                        let exe_lower = info.exe_name.to_lowercase();
                        let still_blocked = if let Ok(guard) = BLOCKLIST.lock() {
                            guard.iter().any(|rule| {
                                !rule.ends_with(".exe")
                                    && matches_blocklist_rule(&exe_lower, &title_lower, rule.as_str())
                            })
                        } else {
                            false
                        };
                        if !still_blocked {
                            eprintln!("[lockdown] Tab closed successfully, new foreground title: \"{}\"", info.title);
                            if let Ok(mut guard) = TAB_CLOSE_SUPPRESSION_UNTIL.lock() {
                                *guard = None;
                            }
                            break;
                        }
                    }
                }

                let _ = app_for_task.emit("lockdown-unblock", UnblockPayload {});
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("Tab close task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Tab closure not supported on this platform".to_string())
    }
}

/// Kill a blocked process by PID. Called when the user clicks "Close" on the overlay.
#[tauri::command]
pub fn kill_blocked_process(
    window: tauri::WebviewWindow,
    pid: u32,
    hwnd: Option<isize>,
) -> Result<(), String> {
    crate::require_window_label(&window, &["block-overlay"])?;
    if !LOCKDOWN_RUNNING.load(Ordering::SeqCst) {
        return Err("Lockdown monitor is not active".to_string());
    }
    eprintln!("[lockdown] kill_blocked_process called for PID {}", pid);

    // Safety: never allow killing our own process
    let own_pid = std::process::id();
    if pid == own_pid || pid == 0 {
        return Err("Cannot kill own process or PID 0".to_string());
    }

    // Validate against BLOCKED_PIDS and capture recorded exe/rule snapshot
    let blocked_entry = {
        let pids = BLOCKED_PIDS
            .lock()
            .map_err(|_| "BLOCKED_PIDS mutex is poisoned".to_string())?;
        pids.iter()
            .find(|e| e.pid == pid)
            .map(|e| (e.exe_name.clone(), e.matched_rule.clone()))
    };

    let Some((recorded_exe, matched_rule)) = blocked_entry else {
        crate::security_audit::record(
            Some(window.app_handle()),
            "HIGH",
            "LOCKDOWN_IPC_DENIED",
            window.label(),
            "kill_blocked_process_pid_not_blocked",
        );
        return Err("PID is not in the blocked list".to_string());
    };

    // Fail closed when process executable name cannot be resolved
    let Some(exe_name) = platform::get_exe_name_by_pid(pid) else {
        return Err("Unable to verify process executable name; refusing to terminate PID".to_string());
    };
    let exe_lower = exe_name.to_lowercase();

    // Explicit OS-critical process denylist
    if is_critical_system_process(&exe_lower) {
        crate::security_audit::record(
            Some(window.app_handle()),
            "HIGH",
            "LOCKDOWN_CRITICAL_PROC_DENIED",
            window.label(),
            &format!("exe={}", exe_lower),
        );
        return Err("Refusing to terminate critical OS process".to_string());
    }

    // Verify executable matches what was recorded at detection time (guards against PID recycling)
    if recorded_exe.is_empty() || exe_lower != recorded_exe {
        return Err("Process executable name does not match recorded blocked process".to_string());
    }

    // Validate active blocklist rules
    {
        let blocklist = BLOCKLIST
            .lock()
            .map_err(|_| "BLOCKLIST mutex is poisoned".to_string())?;

        if !blocklist.contains(&matched_rule) {
            return Err("Matched blocklist rule is no longer active".to_string());
        }

        // Browser / PWA proxy safeguard: require an explicit executable rule before killing the host process
        if is_browser_process(&exe_lower) || is_pwa_proxy_process(&exe_lower) {
            let has_explicit_exe_rule = blocklist
                .iter()
                .any(|rule| rule.ends_with(".exe") && rule == &exe_lower);
            if !has_explicit_exe_rule {
                eprintln!(
                    "[lockdown] Refusing to kill browser/PWA process {} (PID {}) because only website/tab rule matched",
                    exe_name, pid
                );
                return Err("Cannot terminate entire browser process for website block. Use close_blocked_tab.".to_string());
            }
        }

        if matched_rule.ends_with(".exe") && exe_lower != matched_rule {
            return Err("Process executable name does not match the active blocklist rules".to_string());
        }
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
        use windows::Win32::System::Threading::{
            OpenProcess, TerminateProcess, PROCESS_TERMINATE,
        };
        use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};

        // For Windows UWP host (e.g. Microsoft Store Instagram app), close ONLY the blocked window
        // matching the exact hwnd when supplied instead of terminating ApplicationFrameHost.exe.
        if exe_lower == "applicationframehost.exe" {
            let target_hwnd_raw = BLOCKED_HWNDS.lock().ok().and_then(|hwnds| {
                if let Some(requested_hwnd) = hwnd {
                    hwnds
                        .iter()
                        .find(|e| e.pid == pid && e.hwnd == requested_hwnd)
                        .map(|e| e.hwnd)
                } else {
                    hwnds.iter().find(|e| e.pid == pid).map(|e| e.hwnd)
                }
            });
            if let Some(raw) = target_hwnd_raw {
                unsafe {
                    let _ = PostMessageW(HWND(raw as *mut _), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
                eprintln!("[lockdown] Posted WM_CLOSE to UWP HWND {:X}", raw);
                return Ok(());
            }
            return Err("No tracked UWP window handle found to close safely".to_string());
        }

        unsafe {
            match OpenProcess(PROCESS_TERMINATE, false, pid) {
                Ok(handle) => {
                    if let Err(e) = TerminateProcess(handle, 1) {
                        let _ = CloseHandle(handle);
                        return Err(format!("TerminateProcess failed: {}", e));
                    }
                    let _ = CloseHandle(handle);
                }
                Err(e) => {
                    let err_code = e.code().0 as u32;
                    // ERROR_INVALID_PARAMETER (87) means process is not running / PID not found.
                    // If the process is not running, we treat it as successfully closed.
                    if err_code != 87 {
                        return Err(format!("OpenProcess failed: {} (code {})", e, err_code));
                    }
                }
            }
        }
        eprintln!("[lockdown] Process {} terminated successfully or already dead", pid);
    }

    #[cfg(not(target_os = "windows"))]
    {
        return Err("Process termination not supported on this platform".to_string());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyword_rules_never_block_non_browser_apps_by_title() {
        assert!(!matches_blocklist_rule(
            "antigravity.exe",
            "instagram reels ux ui animation interpretation plan",
            "instagram"
        ));
        assert!(!matches_blocklist_rule(
            "code.exe",
            "instagram-notes.md - w - visual studio code",
            "instagram"
        ));
        assert!(!matches_blocklist_rule(
            "explorer.exe",
            "instagram reels",
            "instagram"
        ));
        assert!(!matches_blocklist_rule(
            "windowsterminal.exe",
            "youtube download script",
            "youtube"
        ));
    }

    #[test]
    fn keyword_rules_still_block_browsers_pwas_uwp_and_native_apps() {
        // Browsers
        assert!(matches_blocklist_rule("chrome.exe", "instagram - google chrome", "instagram"));
        assert!(matches_blocklist_rule("msedge.exe", "(2) instagram - personal - microsoft edge", "instagram"));
        assert!(matches_blocklist_rule("brave.exe", "(@user) • instagram photos - brave", "instagram"));
        assert!(matches_blocklist_rule("firefox.exe", "instagram — mozilla firefox", "instagram"));
        assert!(matches_blocklist_rule("operagx.exe", "instagram - opera", "instagram"));

        // PWA proxy
        assert!(matches_blocklist_rule("chrome_proxy.exe", "instagram", "instagram"));

        // Windows Store UWP app (ApplicationFrameHost)
        assert!(matches_blocklist_rule("applicationframehost.exe", "instagram", "instagram"));
        assert!(matches_blocklist_rule("applicationframehost.exe", "instagram - messages", "instagram"));
        assert!(!matches_blocklist_rule("applicationframehost.exe", "settings", "instagram"));
        assert!(!matches_blocklist_rule("applicationframehost.exe", "settings - instagram permissions", "instagram"));

        // Native executable matching rule stem
        assert!(matches_blocklist_rule("instagram.exe", "instagram", "instagram"));
    }

    #[test]
    fn browser_keyword_rules_respect_word_boundaries_and_exe_rules_stay_exact() {
        assert!(!matches_blocklist_rule("chrome.exe", "sidekick app", "kick"));
        assert!(matches_blocklist_rule("chrome.exe", "kick - live streaming", "kick"));
        assert!(!matches_blocklist_rule("chrome.exe", "apex.com docs", "x.com"));
        assert!(matches_blocklist_rule("chrome.exe", "home / x.com", "x.com"));
        assert!(matches_blocklist_rule("steam.exe", "steam", "steam.exe"));
        assert!(!matches_blocklist_rule("chrome.exe", "steam store", "steam.exe"));
    }
}

