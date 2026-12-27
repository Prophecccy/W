// Widget window management for Windows desktop widget
// Uses HWND_BOTTOM z-ordering to keep the widget behind all other windows
// while still being a normal top-level window (fully draggable).

#[cfg(target_os = "windows")]
mod platform {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindow, GetWindowLongPtrW, GetWindowRect, IsWindowVisible,
        SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWLP_HWNDPARENT, GW_HWNDNEXT,
        HWND_BOTTOM, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    /// Configures a window's extended styles for desktop bottom-pinning without altering Z-order.
    pub fn configure_desktop_styles(hwnd: isize) {
        unsafe {
            let target = HWND(hwnd as *mut _);

            // 1. Break parent/owner linkage so the window is completely unowned.
            // An owned window cannot sink below its owner in the Win32 Z-order.
            SetWindowLongPtrW(target, GWLP_HWNDPARENT, 0);

            // 2. Add WS_EX_TOOLWINDOW to hide from Alt+Tab and taskbar without needing an owner.
            // Add WS_EX_NOACTIVATE to prevent the window from stealing focus when clicked.
            // Clear WS_EX_APPWINDOW to ensure it does not appear on the taskbar.
            let ex_style = GetWindowLongPtrW(target, GWL_EXSTYLE);
            let new_style = (ex_style as u32 | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) & !WS_EX_APPWINDOW.0;
            if new_style != ex_style as u32 {
                SetWindowLongPtrW(target, GWL_EXSTYLE, new_style as isize);
            }
        }
    }

    /// Returns true for hidden, cloaked, zero-sized, or desktop shell (Progman/WorkerW) windows
    /// that may legitimately sit below bottom-pinned desktop overlays.
    unsafe fn is_desktop_shell_or_ignored(hwnd: HWND) -> bool {
        if !IsWindowVisible(hwnd).as_bool() {
            return true;
        }

        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return true;
        }

        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err()
            || rect.right <= rect.left
            || rect.bottom <= rect.top
        {
            return true;
        }

        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TOOLWINDOW.0) != 0 {
            return true;
        }

        let mut class_buf = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut class_buf) as usize;
        if len > 0 {
            let name = String::from_utf16_lossy(&class_buf[..len]);
            if matches!(
                name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                return true;
            }
        }

        false
    }

    /// Scans downwards from `hwnd` in Z-order.
    /// Returns `(has_normal_app_below, saw_other_below)`.
    unsafe fn scan_below(hwnd: HWND, other: Option<HWND>) -> (bool, bool) {
        let mut saw_other = false;
        let mut cur = GetWindow(hwnd, GW_HWNDNEXT).unwrap_or(HWND(std::ptr::null_mut()));
        for _ in 0..2048 {
            if cur.0.is_null() {
                break;
            }
            if Some(cur) == other {
                saw_other = true;
            } else if !is_desktop_shell_or_ignored(cur) {
                return (true, saw_other);
            }
            cur = GetWindow(cur, GW_HWNDNEXT).unwrap_or(HWND(std::ptr::null_mut()));
        }
        (false, saw_other)
    }

    /// Ensures `[Normal Apps] -> widget -> sticky-overlay -> Desktop` without ever using
    /// `HWND_NOTOPMOST` or a topmost `GW_HWNDPREV` HWND when repositioning `widget`.
    pub fn ensure_desktop_zorder(widget_hwnd: Option<isize>, sticky_hwnd: Option<isize>) {
        unsafe {
            let w_hwnd = widget_hwnd
                .map(|h| HWND(h as *mut _))
                .filter(|h| IsWindowVisible(*h).as_bool());
            let s_hwnd = sticky_hwnd
                .map(|h| HWND(h as *mut _))
                .filter(|h| IsWindowVisible(*h).as_bool());

            match (w_hwnd, s_hwnd) {
                (Some(w), Some(s)) => {
                    let (widget_has_normal_below, sticky_is_below_widget) = scan_below(w, Some(s));
                    if widget_has_normal_below {
                        // Place widget at the very bottom (below all normal apps), then place
                        // sticky-overlay immediately behind widget asynchronously so the guard
                        // thread can never deadlock against the main UI thread / WebView2.
                        let _ = SetWindowPos(
                            w,
                            HWND_BOTTOM,
                            0, 0, 0, 0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                        );
                        let _ = SetWindowPos(
                            s,
                            w,
                            0, 0, 0, 0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                        );
                    } else if !sticky_is_below_widget {
                        // Widget is already below all normal apps; tuck sticky-overlay directly behind it.
                        let _ = SetWindowPos(
                            s,
                            w,
                            0, 0, 0, 0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                        );
                    }
                }
                (Some(w), None) => {
                    let (has_normal_below, _) = scan_below(w, None);
                    if has_normal_below {
                        let _ = SetWindowPos(
                            w,
                            HWND_BOTTOM,
                            0, 0, 0, 0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                        );
                    }
                }
                (None, Some(s)) => {
                    let (has_normal_below, _) = scan_below(s, None);
                    if has_normal_below {
                        let _ = SetWindowPos(
                            s,
                            HWND_BOTTOM,
                            0, 0, 0, 0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                        );
                    }
                }
                (None, None) => {}
            }
        }
    }

    /// Removes the bottom-pinning and restores normal Alt+Tab visibility.
    pub fn unpin_from_bottom(hwnd: isize) -> Result<(), String> {
        unsafe {
            let target = HWND(hwnd as *mut _);

            // Remove WS_EX_TOOLWINDOW and WS_EX_NOACTIVATE, re-add WS_EX_APPWINDOW
            let ex_style = GetWindowLongPtrW(target, GWL_EXSTYLE);
            let new_style = (ex_style as u32 & !WS_EX_TOOLWINDOW.0 & !WS_EX_NOACTIVATE.0) | WS_EX_APPWINDOW.0;
            SetWindowLongPtrW(target, GWL_EXSTYLE, new_style as isize);
        }
        Ok(())
    }

    /// Moves a window by (dx, dy) pixels using GetWindowRect.
    /// Uses SWP_NOZORDER to preserve whatever z-order the window already has.
    pub fn move_by(hwnd: isize, dx: i32, dy: i32) -> Result<(), String> {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, GetWindowRect, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
            SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        };
        use windows::Win32::Foundation::RECT;

        unsafe {
            let target = HWND(hwnd as *mut _);
            let mut rect = RECT::default();
            GetWindowRect(target, &mut rect)
                .map_err(|e| format!("GetWindowRect failed: {e}"))?;

            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vcx = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let vcy = GetSystemMetrics(SM_CYVIRTUALSCREEN);

            let mut target_x = rect.left + dx;
            let mut target_y = rect.top + dy;
            if vcx > 120 && vcy > 120 {
                // Keep at least 60px of the widget inside the virtual desktop so it can never be lost off-screen.
                let width = (rect.right - rect.left).max(60);
                let min_x = vx - width + 60;
                let max_x = vx + vcx - 60;
                let min_y = vy;
                let max_y = vy + vcy - 60;
                target_x = target_x.clamp(min_x, max_x.max(min_x));
                target_y = target_y.clamp(min_y, max_y.max(min_y));
            }

            SetWindowPos(
                target,
                None,
                target_x,
                target_y,
                0, 0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            ).map_err(|e| format!("SetWindowPos move failed: {e}"))?;
        }
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    pub fn configure_desktop_styles(_hwnd: isize) {}
    pub fn ensure_desktop_zorder(_widget_hwnd: Option<isize>, _sticky_hwnd: Option<isize>) {}
    pub fn unpin_from_bottom(_hwnd: isize) -> Result<(), String> {
        Err("Unpinning is only supported on Windows".to_string())
    }
    pub fn move_by(_hwnd: isize, _dx: i32, _dy: i32) -> Result<(), String> {
        Err("Window move is only supported on Windows".to_string())
    }
}

use tauri::Manager;

/// Pin the widget to the bottom of the Z-order (behind everything else).
#[tauri::command]
pub fn embed_widget_in_desktop(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "widget"])?;
    #[cfg(target_os = "windows")]
    {
        if let Some(widget_window) = app.get_webview_window("widget") {
            if let Ok(hwnd) = widget_window.hwnd() {
                platform::configure_desktop_styles(hwnd.0 as isize);
            }
        }

        if let Some(sticky_window) = app.get_webview_window("sticky-overlay") {
            if let Ok(hwnd) = sticky_window.hwnd() {
                platform::configure_desktop_styles(hwnd.0 as isize);
            }
        }

        let _ = pin_widget_bottom_inner(&app);
    }

    #[cfg(not(target_os = "windows"))]
    {
        return Err("Windows-only feature".to_string());
    }

    Ok(())
}

/// Unpin the widget from the bottom.
#[tauri::command]
pub fn detach_widget_from_desktop(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main"])?;
    #[cfg(target_os = "windows")]
    {
        if let Some(widget_window) = app.get_webview_window("widget") {
            if let Ok(hwnd) = widget_window.hwnd() {
                let _ = platform::unpin_from_bottom(hwnd.0 as isize);
            }
        }
        
        if let Some(sticky_window) = app.get_webview_window("sticky-overlay") {
            if let Ok(hwnd) = sticky_window.hwnd() {
                let _ = platform::unpin_from_bottom(hwnd.0 as isize);
            }
        }
    }

    Ok(())
}

/// Internal helper to re-pin widget and sticky overlay to bottom of Z-order
/// while keeping `widget` deterministically above `sticky-overlay` without swapping.
pub(crate) fn pin_widget_bottom_inner(app: &tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let widget_hwnd = app
            .get_webview_window("widget")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize);
        let sticky_hwnd = app
            .get_webview_window("sticky-overlay")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize);

        platform::ensure_desktop_zorder(widget_hwnd, sticky_hwnd);
    }

    Ok(())
}

/// Re-pin widget to bottom after a drag or focus event.
#[tauri::command]
pub fn pin_widget_bottom(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::require_window_label(&window, &["main", "widget"])?;
    pin_widget_bottom_inner(&app)
}

/// Move the widget window by (dx, dy) pixels — fully native, no async.
#[tauri::command]
pub fn move_widget_by(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    dx: i32,
    dy: i32,
) -> Result<(), String> {
    crate::require_window_label(&window, &["widget"])?;
    // Validate bounds: prevent integer overflow or offscreen coordinate corruption
    if dx.abs() > 4000 || dy.abs() > 4000 {
        return Err("Move delta exceeds allowable display boundaries (-4000..4000)".to_string());
    }

    crate::LAST_MOVE_EVENT_MS.store(crate::now_ms(), std::sync::atomic::Ordering::Relaxed);

    let widget_window = app
        .get_webview_window("widget")
        .ok_or("Widget window not found")?;

    #[cfg(target_os = "windows")]
    {
        let hwnd = widget_window.hwnd().map_err(|e| e.to_string())?;
        platform::move_by(hwnd.0 as isize, dx, dy)?;
    }

    Ok(())
}

/// Spawns a dedicated background thread that actively enforces HWND_BOTTOM
/// for the desktop widget and sticky overlay whenever any application
/// (such as Endfield, browsers, or games) gains focus or changes Z-order.
/// Also continuously monitors display hardware topology (connecting/disconnecting
/// secondary monitors) to auto-resize the sticky-overlay across all monitors
/// and emit `w://monitors-changed` for dynamic window restoration.
pub fn start_desktop_zorder_guard(app: tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, SetWindowPos, GetSystemMetrics,
            SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER,
            SM_CMONITORS, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        };
        use std::sync::atomic::Ordering;
        use std::time::Duration;
        use tauri::Emitter;

        std::thread::spawn(move || {
            let mut last_mon_count = unsafe { GetSystemMetrics(SM_CMONITORS) };
            let mut last_virt_screen = unsafe {
                (
                    GetSystemMetrics(SM_XVIRTUALSCREEN),
                    GetSystemMetrics(SM_YVIRTUALSCREEN),
                    GetSystemMetrics(SM_CXVIRTUALSCREEN),
                    GetSystemMetrics(SM_CYVIRTUALSCREEN),
                )
            };

            loop {
                std::thread::sleep(Duration::from_millis(500));

                // ── 1. Monitor & Display Topology Detection ──────────────────────────
                let mon_count = unsafe { GetSystemMetrics(SM_CMONITORS) };
                let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
                let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
                let vcx = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
                let vcy = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };

                if mon_count != last_mon_count || (vx, vy, vcx, vcy) != last_virt_screen {
                    last_mon_count = mon_count;
                    last_virt_screen = (vx, vy, vcx, vcy);

                    // Resize sticky-overlay to cover the new virtual desktop spanning all monitors
                    if vcx > 0 && vcy > 0 {
                        if let Some(sticky_win) = app.get_webview_window("sticky-overlay") {
                            if let Ok(shwnd) = sticky_win.hwnd() {
                                unsafe {
                                    let _ = SetWindowPos(
                                        HWND(shwnd.0 as *mut _),
                                        HWND(0 as *mut _),
                                        vx, vy, vcx, vcy,
                                        SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                                    );
                                }
                            }
                        }
                    }

                    // Emit event to all windows (widget, main, sticky-canvas)
                    let _ = app.emit("w://monitors-changed", serde_json::json!({
                        "monitorCount": mon_count,
                        "virtualScreen": { "x": vx, "y": vy, "width": vcx, "height": vcy }
                    }));
                }

                // ── 2. Skip Z-order defense during active drag ────────────────────────
                let now = crate::now_ms();
                let last_move = crate::LAST_MOVE_EVENT_MS.load(Ordering::Relaxed);
                if now.saturating_sub(last_move) < 600 || crate::sticky_overlay::is_sticky_drag_mode() {
                    continue;
                }

                // ── 3. Query active foreground window ─────────────────────────────────
                let fg = unsafe { GetForegroundWindow() };
                if fg.0.is_null() {
                    continue;
                }

                // ── 4. Resolve widget and sticky overlay handles ──────────────────────
                let widget_hwnd = app.get_webview_window("widget").and_then(|w| w.hwnd().ok());
                let sticky_hwnd = app.get_webview_window("sticky-overlay").and_then(|w| w.hwnd().ok());

                let is_fg_widget = widget_hwnd.map(|h| h.0 as isize == fg.0 as isize).unwrap_or(false);
                let is_fg_sticky = sticky_hwnd.map(|h| h.0 as isize == fg.0 as isize).unwrap_or(false);

                // If foreground window is not the widget itself, ensure widget and sticky are at HWND_BOTTOM
                if !is_fg_widget && !is_fg_sticky {
                    let _ = pin_widget_bottom_inner(&app);
                }
            }
        });
    }
}

