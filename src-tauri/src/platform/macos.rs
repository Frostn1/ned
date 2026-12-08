use objc::{class, msg_send, sel, sel_impl};
use std::{
    ffi::c_void,
    path::PathBuf,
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

use super::{tuning, ENABLED, STATE};
use crate::{
    border::Border,
    edges::{route, Point},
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

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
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
    let main = CGDisplay::main().id;
    let mut monitors: Vec<_> = CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(index, id)| {
            let display = CGDisplay::new(id);
            let bounds = display.bounds();
            let mut model = String::new();
            let mut scale = 1.0;
            unsafe {
                let screens: *mut objc::runtime::Object = msg_send![class!(NSScreen), screens];
                let count: usize = msg_send![screens, count];
                for screen_index in 0..count {
                    let screen: *mut objc::runtime::Object = msg_send![screens, objectAtIndex: screen_index];
                    let description: *mut objc::runtime::Object = msg_send![screen, deviceDescription];
                    let key: *mut objc::runtime::Object = msg_send![class!(NSString), stringWithUTF8String: b"NSScreenNumber\0".as_ptr()];
                    let number: *mut objc::runtime::Object = msg_send![description, objectForKey: key];
                    let screen_id: u32 = msg_send![number, unsignedIntValue];
                    if screen_id == id {
                        let localized: *mut objc::runtime::Object = msg_send![screen, localizedName];
                        let utf8: *const i8 = msg_send![localized, UTF8String];
                        if !utf8.is_null() {
                            model = std::ffi::CStr::from_ptr(utf8).to_string_lossy().into_owned();
                        }
                        scale = msg_send![screen, backingScaleFactor];
                        break;
                    }
                }
            }
            Monitor {
                id: display_uuid(id),
                name: format!("Display {}", id),
                model: if model.is_empty() { format!("Display {}", index + 1) } else { model },
                scale,
                primary: id == main,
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
        .collect();
    crate::monitor::unique_models(&mut monitors);
    monitors
}

pub(crate) fn wallpaper(id: &str) -> Option<PathBuf> {
    let display = CGDisplay::active_displays()
        .ok()?
        .into_iter()
        .find(|display| display_uuid(*display).eq_ignore_ascii_case(id))?;
    unsafe {
        let screens: *mut objc::runtime::Object = msg_send![class!(NSScreen), screens];
        let count: usize = msg_send![screens, count];
        for index in 0..count {
            let screen: *mut objc::runtime::Object = msg_send![screens, objectAtIndex: index];
            let description: *mut objc::runtime::Object = msg_send![screen, deviceDescription];
            let key: *mut objc::runtime::Object =
                msg_send![class!(NSString), stringWithUTF8String: b"NSScreenNumber\0".as_ptr()];
            let number: *mut objc::runtime::Object = msg_send![description, objectForKey: key];
            let screen_id: u32 = msg_send![number, unsignedIntValue];
            if screen_id != display {
                continue;
            }
            let workspace: *mut objc::runtime::Object =
                msg_send![class!(NSWorkspace), sharedWorkspace];
            let url: *mut objc::runtime::Object =
                msg_send![workspace, desktopImageURLForScreen: screen];
            if url.is_null() {
                return None;
            }
            let path: *mut objc::runtime::Object = msg_send![url, path];
            let utf8: *const i8 = msg_send![path, UTF8String];
            if utf8.is_null() {
                return None;
            }
            return Some(PathBuf::from(
                std::ffi::CStr::from_ptr(utf8)
                    .to_string_lossy()
                    .into_owned(),
            ));
        }
    }
    None
}

pub(crate) fn capture(id: &str) -> Option<image::DynamicImage> {
    if !screen_capture_allowed() {
        return None;
    }
    let display = CGDisplay::active_displays()
        .ok()?
        .into_iter()
        .find(|display| display_uuid(*display).eq_ignore_ascii_case(id))?;
    let source = CGDisplay::new(display).image()?;
    if source.bits_per_pixel() != 32 {
        return None;
    }
    let (width, height, stride) = (source.width(), source.height(), source.bytes_per_row());
    let data = source.data();
    if stride < width * 4 || data.bytes().len() < stride * height {
        return None;
    }
    let mut pixels = Vec::with_capacity(width * height * 4);
    for row in data.bytes().chunks(stride).take(height) {
        for pixel in row[..width * 4].chunks_exact(4) {
            pixels.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
        }
    }
    let image = image::RgbaImage::from_raw(width as u32, height as u32, pixels)?;
    // thumbnail() box-filters, so a once-a-second 5K grab stays cheap.
    Some(image::DynamicImage::ImageRgba8(image).thumbnail(480, u32::MAX))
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
                if let Ok(state) = STATE.try_read() {
                    if let Some(point) = route(
                        ENABLED.load(Ordering::Relaxed),
                        &state.0,
                        &state.1,
                        tuning(),
                        from,
                        to,
                    ) {
                        let target = CGPoint::new(point.x as f64, point.y as f64);
                        unsafe {
                            CGWarpMouseCursorPosition(target);
                            CGAssociateMouseAndMouseCursorPosition(true);
                        }
                        *previous = Some(point);
                        return CallbackResult::Drop;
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

pub(crate) fn screen_capture_allowed() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

pub(crate) fn request_screen_capture() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}
