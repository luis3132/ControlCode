//! El iPhone o iPad físico al lado del simulador: la pantalla del aparato de verdad espejada en la ventana, por
//! el cable o por Wi-Fi, con toque, botones y teclado por el HID del CoreDevice.
//!
//! La conversación con el aparato (CoreDevice, privado) queda en un helper aparte (`helpers/iphone-mirror`), para
//! que una interfaz equivocada tire abajo solo al helper. La app lee los paquetes del video, arma los cuadros
//! (`model`), los decodifica con VideoToolbox y muestra la `IOSurface` en una capa nuestra por encima del webview,
//! como la pantalla del simulador. Cómo funciona y qué se midió: `docs/IOS.md`.

pub mod model;
#[cfg(target_os = "macos")]
pub(crate) mod native;
#[cfg(target_os = "macos")]
pub(crate) mod ops;
#[cfg(target_os = "macos")]
pub(crate) mod session;
#[cfg(target_os = "macos")]
pub(crate) mod sessions;
#[cfg(test)]
mod test;
