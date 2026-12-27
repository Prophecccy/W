// Sticky overlay hit-testing for Windows.
//
// ARCHITECTURE:
// - A background thread polls GetCursorPos() at ~60fps (16ms intervals)
// - When cursor enters a sticky note region → set_ignore_cursor_events(false)
//   so the webview receives pointer events
// - When cursor leaves all regions → set_ignore_cursor_events(true)
//   so clicks pass through to the desktop/taskbar
// - During drag mode, the window is ALWAYS interactive to prevent
//   stutter from the cursor leaving the note's bounding box mid-drag
//
// CLICK-THROUGH — TWO-LAYER STRATEGY:
// Layer 1 (Tauri): set_ignore_cursor_events() on the WebviewWindow — toggled
//   by the polling thread.
//
// Layer 2 (CSS): pointer-events: none on .sticky-canvas — ensures the
//   WebView2 renderer ignores clicks on empty space even if the ignores state
//   have not toggled yet. Individual .sticky-note elements override
//   with pointer-events: auto.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::Manager;

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::POINT;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

#[cfg(target_os = "windows")]
fn configure_sticky_styles(hwnd: isize) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWLP_HWNDPARENT, GWL_EXSTYLE,
        SWP_ASYNCWINDOWPOS, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };
    unsafe {
        let target = windows::Win32::Foundation::HWND(hwnd as *mut _);

        // Break parent/owner linkage once on setup so the overlay can sink to HWND_BOTTOM.
        SetWindowLongPtrW(target, GWLP_HWNDPARENT, 0);

        let ex_style = GetWindowLongPtrW(target, GWL_EXSTYLE) as u32;
        let new_style =
            (ex_style | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0 | WS_EX_LAYERED.0)
                & !WS_EX_APPWINDOW.0;

        if new_style != ex_style {
            SetWindowLongPtrW(target, GWL_EXSTYLE, new_style as isize);
            let _ = SetWindowPos(
                target,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED
                    | SWP_NOMOVE
                    | SWP_NOSIZE
                    | SWP_NOZORDER
                    | SWP_NOACTIVATE
                    | SWP_ASYNCWINDOWPOS,
            );
        }
    }
}

#[cfg(target_os = "windows")]
fn is_hwnd_click_through(hwnd: isize) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    };
    unsafe {
        let target = windows::Win32::Foundation::HWND(hwnd as *mut _);
        let ex_style = GetWindowLongPtrW(target, GWL_EXSTYLE) as u32;
        let required = WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0;
        (ex_style & required) == required
    }
}

#[cfg(target_os = "windows")]
pub fn set_click_through(hwnd: isize, ignore: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_ASYNCWINDOWPOS,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_LAYERED,
        WS_EX_TRANSPARENT,
    };
    unsafe {
        let target = windows::Win32::Foundation::HWND(hwnd as *mut _);
        let ex_style = GetWindowLongPtrW(target, GWL_EXSTYLE) as u32;
        let new_style = if ignore {
            // Both WS_EX_LAYERED and WS_EX_TRANSPARENT are required on Windows for
            // mouse events to pass through to other processes (e.g. Explorer desktop).
            ex_style | WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0
        } else {
            // Clear only WS_EX_TRANSPARENT so WS_EX_LAYERED stays preserved and avoids
            // DWM layer-toggle flicker while interacting with sticky notes.
            ex_style & !WS_EX_TRANSPARENT.0
        };

        if new_style != ex_style {
            SetWindowLongPtrW(target, GWL_EXSTYLE, new_style as isize);
            let _ = SetWindowPos(
                target,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED
                    | SWP_NOMOVE
                    | SWP_NOSIZE
                    | SWP_NOZORDER
                    | SWP_NOACTIVATE
                    | SWP_ASYNCWINDOWPOS,
            );
        }
    }
}

// ─── Shared state ────────────────────────────────────────────────

#[derive(Clone)]
struct StickyRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

struct InteractionState {
    is_ignoring: bool,
    drag_mode: bool,
    drag_started_at: Option<Instant>,
    drag_saw_button_down: bool,
}

/// Regions that are "interactive" (sticky note bounding boxes, DPI-scaled)
static REGIONS: Mutex<Vec<StickyRect>> = Mutex::new(Vec::new());

/// Controls the polling thread lifecycle
static RUNNING: AtomicBool = AtomicBool::new(false);
static POLLING_GENERATION: AtomicU64 = AtomicU64::new(0);
static POLLING_THREAD: Mutex<Option<thread::JoinHandle<()>>> = Mutex::new(None);
/// Monotonic sequence bumped on explicit interactive/drag transitions so the polling
/// thread never overwrites a newer command after releasing INTERACTION_STATE.
static STYLE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Single lock guarding drag_mode, is_ignoring, and click-through style transitions.
static INTERACTION_STATE: Mutex<InteractionState> = Mutex::new(InteractionState {
    is_ignoring: true,
    drag_mode: false,
    drag_started_at: None,
    drag_saw_button_down: false,
});

const DRAG_WATCHDOG_TIMEOUT: Duration = Duration::from_secs(15);
const DRAG_RELEASE_GRACE: Duration = Duration::from_millis(500);

/// Returns true while the user is actively dragging a sticky note so desktop Z-order guards yield.
pub fn is_sticky_drag_mode() -> bool {
    INTERACTION_STATE
        .lock()
        .map(|s| s.drag_mode)
        .unwrap_or(false)
}

// ─── Helpers ─────────────────────────────────────────────────────

fn point_in_any_region(x: i32, y: i32, regions: &[StickyRect]) -> bool {
    // Generous padding for easier targeting
    const PAD: i32 = 16;
    for r in regions {
        if x >= r.left - PAD
            && x <= r.right + PAD
            && y >= r.top - PAD
            && y <= r.bottom + PAD
        {
            return true;
        }
    }
    false
}

fn point_near_any_region(x: i32, y: i32, regions: &[StickyRect]) -> bool {
    const NEAR_THRESHOLD: i32 = 150;
    for r in regions {
        let dx = if x < r.left {
            r.left - x
        } else if x > r.right {
            x - r.right
        } else {
            0
        };
        let dy = if y < r.top {
            r.top - y
        } else if y > r.bottom {
            y - r.bottom
        } else {
            0
        };
        if dx <= NEAR_THRESHOLD && dy <= NEAR_THRESHOLD {
            return true;
        }
    }
    false
}

// ─── Polling thread ──────────────────────────────────────────────

#[cfg(target_os = "windows")]
fn start_polling(app_handle: tauri::AppHandle) -> Result<(), String> {
    let gen = POLLING_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    RUNNING.store(true, Ordering::SeqCst);

    let spawn_res = thread::Builder::new()
        .name("sticky-hit-test".to_string())
        .spawn(move || {
            use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};

            while RUNNING.load(Ordering::SeqCst) && POLLING_GENERATION.load(Ordering::SeqCst) == gen {
                // Safety watchdog for drag mode even while overlay is hidden
                let drag_mode_active = {
                    if let Ok(mut state) = INTERACTION_STATE.lock() {
                        if state.drag_mode {
                            let lbutton_down = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 };
                            if lbutton_down {
                                state.drag_saw_button_down = true;
                            }
                            let timed_out = state
                                .drag_started_at
                                .map(|t| t.elapsed() >= DRAG_WATCHDOG_TIMEOUT)
                                .unwrap_or(true);
                            let released = !lbutton_down
                                && (state.drag_saw_button_down
                                    || state
                                        .drag_started_at
                                        .map(|t| t.elapsed() >= DRAG_RELEASE_GRACE)
                                        .unwrap_or(false));
                            if timed_out || released {
                                state.drag_mode = false;
                                state.drag_started_at = None;
                                state.drag_saw_button_down = false;
                            }
                        }
                        state.drag_mode
                    } else {
                        false
                    }
                };

                let Some(win) = app_handle.get_webview_window("sticky-overlay") else {
                    thread::sleep(Duration::from_millis(250));
                    continue;
                };

                if !win.is_visible().unwrap_or(false) {
                    thread::sleep(Duration::from_millis(250));
                    continue;
                }

                let mut pt = POINT::default();
                let got_pos = unsafe { GetCursorPos(&mut pt).is_ok() };

                let mut near_region = false;
                let mut in_drag = drag_mode_active;

                if got_pos {
                    let mut over_note = {
                        if let Ok(guard) = REGIONS.lock() {
                            near_region = point_near_any_region(pt.x, pt.y, &guard);
                            point_in_any_region(pt.x, pt.y, &guard)
                        } else {
                            false
                        }
                    };

                    // Look up widget window dynamically so recreating it never leaves a stale handle.
                    if over_note && !in_drag {
                        if let Some(w_win) = app_handle.get_webview_window("widget") {
                            if w_win.is_visible().unwrap_or(false) {
                                if let Ok(w_hwnd) = w_win.hwnd() {
                                    use windows::Win32::Foundation::RECT;
                                    use windows::Win32::Graphics::Gdi::PtInRect;
                                    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
                                    let mut w_rect = RECT::default();
                                    unsafe {
                                        if GetWindowRect(
                                            windows::Win32::Foundation::HWND(w_hwnd.0),
                                            &mut w_rect,
                                        )
                                        .is_ok()
                                            && PtInRect(&w_rect, pt).as_bool()
                                        {
                                            over_note = false;
                                        }
                                    }
                                }
                            }
                        }
                    }

                    let (should_ignore, seq) = if let Ok(mut state) = INTERACTION_STATE.lock() {
                        in_drag = state.drag_mode;
                        let ignore = !over_note && !state.drag_mode;
                        state.is_ignoring = ignore;
                        (ignore, STYLE_SEQ.load(Ordering::Acquire))
                    } else {
                        (!over_note && !in_drag, STYLE_SEQ.load(Ordering::Acquire))
                    };

                    // Never hold INTERACTION_STATE across Win32 calls (prevents cross-thread deadlocks).
                    if STYLE_SEQ.load(Ordering::Acquire) == seq {
                        if let Ok(hwnd) = win.hwnd() {
                            let h = hwnd.0 as isize;
                            let currently_transparent = is_hwnd_click_through(h);
                            if should_ignore != currently_transparent
                                && STYLE_SEQ.load(Ordering::Acquire) == seq
                            {
                                set_click_through(h, should_ignore);
                            }
                        }
                    }
                }

                // Dynamic sleep throttling based on distance
                let sleep_dur = if near_region || in_drag {
                    16
                } else {
                    100
                };
                thread::sleep(Duration::from_millis(sleep_dur));
            }
        });

    let handle = match spawn_res {
        Ok(h) => h,
        Err(e) => {
            RUNNING.store(false, Ordering::SeqCst);
            return Err(format!("Failed to spawn sticky hit-test thread: {e}"));
        }
    };

    if let Ok(mut guard) = POLLING_THREAD.lock() {
        *guard = Some(handle);
    }
    Ok(())
}

fn stop_polling() {
    RUNNING.store(false, Ordering::SeqCst);
    POLLING_GENERATION.fetch_add(1, Ordering::SeqCst);

    if let Ok(mut state) = INTERACTION_STATE.lock() {
        state.drag_mode = false;
        state.drag_started_at = None;
        state.drag_saw_button_down = false;
    }

    let handle = POLLING_THREAD.lock().ok().and_then(|mut g| g.take());
    if let Some(h) = handle {
        let deadline = Instant::now() + Duration::from_millis(500);
        while !h.is_finished() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        if h.is_finished() {
            let _ = h.join();
        } else {
            eprintln!("[sticky_overlay] Hit-test thread did not exit within 500ms timeout");
        }
    }
}

// ─── Tauri commands ──────────────────────────────────────────────

#[derive(Deserialize)]
pub struct JsRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// Start the polling thread that toggles click-through on the sticky overlay.
#[tauri::command]
pub fn start_sticky_hit_test(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "sticky-overlay"])?;
    let overlay = app
        .get_webview_window("sticky-overlay")
        .ok_or("sticky-overlay window not found")?;

    stop_polling();

    // Update shared state before issuing Win32 style calls so INTERACTION_STATE is never held across Win32.
    {
        if let Ok(mut state) = INTERACTION_STATE.lock() {
            state.is_ignoring = true;
            state.drag_mode = false;
            state.drag_started_at = None;
            state.drag_saw_button_down = false;
            STYLE_SEQ.fetch_add(1, Ordering::Release);
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = overlay.hwnd() {
            let h = hwnd.0 as isize;
            configure_sticky_styles(h);
            set_click_through(h, true);
        }
    }
    #[cfg(not(target_os = "windows"))]
    overlay
        .set_ignore_cursor_events(true)
        .map_err(|e| format!("set_ignore_cursor_events failed: {e}"))?;

    if let Ok(mut guard) = REGIONS.lock() {
        guard.clear();
    }

    #[cfg(target_os = "windows")]
    start_polling(app)?;

    Ok(())
}

/// Stop the polling thread.
#[tauri::command]
pub fn stop_sticky_hit_test(window: tauri::WebviewWindow) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "sticky-overlay"])?;
    stop_polling();
    Ok(())
}

/// Update the sticky note bounding boxes for hit-testing.
/// Coordinates must be in physical (screen) pixels.
#[tauri::command]
pub fn update_sticky_regions(
    window: tauri::WebviewWindow,
    regions: Vec<JsRect>,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "sticky-overlay"])?;
    // Defense: limit regions to prevent memory exhaustion and validate coordinate geometry (triple-4K safe)
    const MAX_REGIONS: usize = 50;
    const MAX_COORD: i32 = 32_768;
    const MIN_COORD: i32 = -32_768;

    let rects: Vec<StickyRect> = regions
        .into_iter()
        .take(MAX_REGIONS)
        .filter_map(|r| {
            // Validate bounding box: left <= right and top <= bottom
            if r.left <= r.right && r.top <= r.bottom
                && r.left >= MIN_COORD && r.right <= MAX_COORD
                && r.top >= MIN_COORD && r.bottom <= MAX_COORD
            {
                Some(StickyRect {
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                })
            } else {
                None
            }
        })
        .collect();
    if let Ok(mut guard) = REGIONS.lock() {
        *guard = rects;
    }
    Ok(())
}

/// Force the overlay to be interactive right now.
/// Called on pointerDown to ensure the first click registers
/// even if the polling thread hasn't caught up yet.
#[tauri::command]
pub fn force_sticky_interactive(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "sticky-overlay"])?;
    let was_ignoring = {
        let mut state = INTERACTION_STATE
            .lock()
            .map_err(|_| "INTERACTION_STATE mutex is poisoned".to_string())?;
        let prev = state.is_ignoring;
        state.is_ignoring = false;
        STYLE_SEQ.fetch_add(1, Ordering::Release);
        prev
    };
    if let Some(overlay) = app.get_webview_window("sticky-overlay") {
        #[cfg(target_os = "windows")]
        {
            let _ = was_ignoring;
            if let Ok(hwnd) = overlay.hwnd() {
                let h = hwnd.0 as isize;
                if is_hwnd_click_through(h) {
                    set_click_through(h, false);
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        if was_ignoring {
            overlay
                .set_ignore_cursor_events(false)
                .map_err(|e| format!("force interactive failed: {e}"))?;
        }
    }
    Ok(())
}

/// Toggle drag mode. When dragging, the overlay stays interactive
/// regardless of cursor position to prevent stutter.
#[tauri::command]
pub fn set_sticky_drag_mode(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    dragging: bool,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "sticky-overlay"])?;
    {
        let mut state = INTERACTION_STATE
            .lock()
            .map_err(|_| "INTERACTION_STATE mutex is poisoned".to_string())?;

        state.drag_mode = dragging;
        if dragging {
            state.drag_started_at = Some(Instant::now());
            #[cfg(target_os = "windows")]
            {
                use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
                state.drag_saw_button_down = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 };
            }
            #[cfg(not(target_os = "windows"))]
            {
                state.drag_saw_button_down = false;
            }
            state.is_ignoring = false;
        } else {
            state.drag_started_at = None;
            state.drag_saw_button_down = false;
        }
        STYLE_SEQ.fetch_add(1, Ordering::Release);
    }

    if dragging {
        if let Some(overlay) = app.get_webview_window("sticky-overlay") {
            #[cfg(target_os = "windows")]
            {
                if let Ok(hwnd) = overlay.hwnd() {
                    let h = hwnd.0 as isize;
                    if is_hwnd_click_through(h) {
                        set_click_through(h, false);
                    }
                }
            }
            #[cfg(not(target_os = "windows"))]
            let _ = overlay.set_ignore_cursor_events(false);
        }
    }

    Ok(())
}
