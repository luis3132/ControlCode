//! Los simuladores de iOS dentro de Control Code: los del Xcode, prendidos sin la app
//! Simulator, con la pantalla mostrada directo en la ventana (la `IOSurface` del simulador
//! en una capa nuestra, sin copiar cuadros) y el toque por el mismo HID que usa Simulator.
//!
//! Cómo funciona por dentro, y por qué cada API privada: `docs/IOS.md`.

// Fuera de macOS se compilan igual, para los tests.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod model;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod slim;
#[cfg(target_os = "macos")]
pub mod native;
#[cfg(target_os = "macos")]
pub mod ops;
#[cfg(test)]
mod test;
