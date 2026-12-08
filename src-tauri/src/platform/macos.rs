use std::{
    ffi::c_void,
    ptr,
    sync::{atomic::Ordering, Mutex},
    time::Duration,
};

use core_foundation::{
    base::{CFRelease, TCFType},
    boolean::CFBoolean,
    dictionary::CFDictionary,
    runloop::CFRunLoop,
    string::{CFString, CFStringRef},
};
use core_graphics::{
    display::{CGDisplay, CGDisplayRegisterReconfigurationCallback},
    event::{
        CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType,
        CallbackResult,
    },
    geometry::CGPoint,
};
use tauri::{AppHandle, Emitter};

use super::{ENABLED, STATE};
use crate::{
    border::Border,
    edges::{teleport, Point},
    monitor::Monitor,
};

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrustedWithOptions(options: core_foundation::dictionary::CFDictionaryRef)
        -> bool;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn CGWarpMouseCursorPosition(point: CGPoint) -> i32;
    fn CGAssociateMouseAndMouseCursorPosition(connected: bool) -> i32;
}

#[link(name = "ColorSync", kind = "framework")]
extern "C" {
    fn CGDisplayCreateUUIDFromDisplayID(display: u32) -> core_foundation::uuid::CFUUIDRef;
    fn CFUUIDCreateString(
        allocator: core_foundation::base::CFAllocatorRef,
        uuid: core_foundation::uuid::CFUUIDRef,
    ) -> CFStringRef;
}

fn display_uuid(id: u32) -> String {
    unsafe {
        let uuid = CGDisplayCreateUUIDFromDisplayID(id);
        if uuid.is_null() {
            return id.to_string();
        }
        let value = CFUUIDCreateString(ptr::null(), uuid);
        CFRelease(uuid as *const _);
        if value.is_null() {
            return id.to_string();
        }
        CFString::wrap_under_create_rule(value).to_string()
    }
}

pub(crate) fn list_monitors() -> Vec<Monitor> {
    CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| {
            let display = CGDisplay::new(id);
            let bounds = display.bounds();
            Monitor {
                id: display_uuid(id),
                name: format!("Display {}", id),
                border: Border {
                    left: bounds.origin.x.round() as i32,
                    top: bounds.origin.y.round() as i32,
                    right: (bounds.origin.x + bounds.size.width).round() as i32,
                    bottom: (bounds.origin.y + bounds.size.height).round() as i32,
                },
                width: display.pixels_wide() as i32,
                height: display.pixels_high() as i32,
            }
        })
        .collect()
}

unsafe extern "C" fn displays_changed(_: u32, flags: u32, user_info: *const c_void) {
    if flags & 1 != 0 {
        return;
    }
    let app = &*(user_info as *const AppHandle);
    let monitors = list_monitors();
    let mut state = STATE.write().unwrap();
    if state.0 != monitors {
        state.0 = monitors;
        let _ = app.emit("monitors-changed", ());
    }
}

pub(crate) fn start(app: AppHandle) {
    let callback_app = Box::into_raw(Box::new(app.clone()));
    unsafe {
        CGDisplayRegisterReconfigurationCallback(displays_changed, callback_app as *const c_void);
    }
    std::thread::spawn(move || loop {
        let previous = Mutex::new(None);
        let tap = CGEventTap::with_enabled(
            CGEventTapLocation::Session,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::Default,
            vec![
                CGEventType::MouseMoved,
                CGEventType::LeftMouseDragged,
                CGEventType::RightMouseDragged,
                CGEventType::OtherMouseDragged,
            ],
            move |_, _, event| {
                let location = event.location();
                let to = Point {
                    x: location.x.round() as i32,
                    y: location.y.round() as i32,
                };
                let mut previous = previous.lock().unwrap();
                let from = previous.replace(to).unwrap_or(to);
                if ENABLED.load(Ordering::Relaxed) {
                    if let Ok(state) = STATE.try_read() {
                        if let Some(point) = teleport(&state.0, &state.1, from, to) {
                            let target = CGPoint::new(point.x as f64, point.y as f64);
                            unsafe {
                                CGWarpMouseCursorPosition(target);
                                CGAssociateMouseAndMouseCursorPosition(true);
                            }
                            *previous = Some(point);
                            return CallbackResult::Drop;
                        }
                    }
                }
                CallbackResult::Keep
            },
            CFRunLoop::run_current,
        );
        if tap.is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_secs(2));
    });
}

fn trusted(prompt: bool) -> bool {
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let value = CFBoolean::from(prompt);
        let options = CFDictionary::from_CFType_pairs(&[(key, value)]);
        AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef())
    }
}

pub(crate) fn permission() -> bool {
    trusted(false)
}

pub(crate) fn request_permission() -> bool {
    let result = trusted(true);
    let _ = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn();
    result
}
