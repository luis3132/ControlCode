use objc2_app_kit::{NSColor, NSColorSpace};

pub fn hex() -> Option<String> {
    let color = NSColor::controlAccentColor().colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
    let byte = |c: f64| (c.clamp(0.0, 1.0) * 255.0).round() as u8;
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        byte(color.redComponent()),
        byte(color.greenComponent()),
        byte(color.blueComponent())
    ))
}
