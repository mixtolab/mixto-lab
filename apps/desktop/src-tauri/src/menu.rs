//! The menu of the app, in the language of the computer. The one that comes with Tauri is only in English.
use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Item, Submenu},
    AppHandle, Wry,
};

const UPDATES: &str = "look-for-updates";

/// Each entry in English and in Spanish, as macOS calls them.
fn say(english: &'static str, spanish: &'static str) -> &'static str {
    if crate::in_spanish() {
        spanish
    } else {
        english
    }
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    if !cfg!(target_os = "macos") {
        return Menu::default(app);
    }
    let info = app.package_info();
    let about = AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        ..Default::default()
    };
    let line = || Item::separator(app);
    let own = Submenu::with_items(
        app,
        &info.name,
        true,
        &[
            &Item::about(
                app,
                Some(say("About Mixto Lab", "Acerca de Mixto Lab")),
                Some(about),
            )?,
            &MenuItem::with_id(
                app,
                UPDATES,
                say("Check for Updates…", "Buscar actualizaciones…"),
                true,
                None::<&str>,
            )?,
            &line()?,
            &Item::services(app, Some(say("Services", "Servicios")))?,
            &line()?,
            &Item::hide(app, Some(say("Hide Mixto Lab", "Ocultar Mixto Lab")))?,
            &Item::hide_others(app, Some(say("Hide Others", "Ocultar otros")))?,
            &line()?,
            &Item::quit(app, Some(say("Quit Mixto Lab", "Salir de Mixto Lab")))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        say("Edit", "Edición"),
        true,
        &[
            &Item::undo(app, Some(say("Undo", "Deshacer")))?,
            &Item::redo(app, Some(say("Redo", "Rehacer")))?,
            &line()?,
            &Item::cut(app, Some(say("Cut", "Cortar")))?,
            &Item::copy(app, Some(say("Copy", "Copiar")))?,
            &Item::paste(app, Some(say("Paste", "Pegar")))?,
            &Item::select_all(app, Some(say("Select All", "Seleccionar todo")))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        say("Window", "Ventana"),
        true,
        &[
            &Item::minimize(app, Some(say("Minimize", "Minimizar")))?,
            &Item::maximize(app, Some(say("Zoom", "Zoom")))?,
            &Item::fullscreen(
                app,
                Some(say("Enter Full Screen", "Usar pantalla completa")),
            )?,
            &line()?,
            &Item::close_window(app, Some(say("Close", "Cerrar")))?,
        ],
    )?;
    Menu::with_items(app, &[&own, &edit, &window])
}

pub fn chosen(app: &AppHandle, id: &str) {
    if id == UPDATES {
        crate::updates::look_now(app);
    }
}
