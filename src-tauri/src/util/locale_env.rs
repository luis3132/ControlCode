//! El locale con el que corren las TUIs en macOS.
//!
//! Una app abierta desde el Dock no recibe `LANG` ni `LC_*`: los define Terminal.app, no el
//! sistema. Sin ellos `pbcopy` interpreta su entrada como MacRoman, y como las TUIs copian
//! con `pbcopy`, «guía» terminaba en el portapapeles como «gu√≠a».
//!
//! Se define solo `LC_CTYPE` (la codificación) y no `LANG`, para no cambiarle a nadie el
//! idioma de los mensajes ni el formato de las fechas. Y `en_US.UTF-8` en vez de armarlo con
//! la región del usuario: combinaciones como `en_CO.UTF-8` no existen, y con un locale que no
//! existe `pbcopy` falla igual que sin ninguno.

const UTF8_CTYPE: &str = "en_US.UTF-8";

/// El `LC_CTYPE` que hay que definir, o `None` si el entorno ya trae un locale: lo que haya
/// elegido el usuario gana. Una variable vacía cuenta como no definida, igual que en POSIX.
pub(super) fn missing_ctype(get: impl Fn(&str) -> Option<std::ffi::OsString>) -> Option<&'static str> {
    let defined = ["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|var| get(var).is_some_and(|v| !v.is_empty()));
    (!defined).then_some(UTF8_CTYPE)
}

/// Lo deja en el entorno del proceso, de donde lo hereda todo lo que lanza la app.
///
/// Mismo requisito que `path_env::configure`: con el proceso todavía en un solo hilo.
pub fn configure() {
    if let Some(ctype) = missing_ctype(|var| std::env::var_os(var)) {
        // SAFETY: se llama desde `app::run` antes de crear el primer hilo.
        unsafe { std::env::set_var("LC_CTYPE", ctype) };
    }
}
