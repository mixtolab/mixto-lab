//! The app keeps itself up to date (ADR 0308). It asks on its own whether there is a newer version, brings
//! it in the background and tells the page, which shows how it is going and offers to restart (ADR 0319). For
//! whoever prefers to go on, it is put in place on closing. Nothing that does not carry the signature of
//! the project is installed.
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogBuilder, MessageDialogButtons, MessageDialogKind,
};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The first look waits for the app to have opened: it does not compete with what the person came for.
const FIRST_LOOK: Duration = Duration::from_secs(10);
const BETWEEN_LOOKS: Duration = Duration::from_secs(4 * 60 * 60);

/// Where a page goes to ask for the restart. It is all a page can ask of this program.
pub const RESTART: &str = "mixto-app:restart";

#[derive(Default)]
pub struct Updates {
    /// The version that is already here and waits for the app to close.
    ready: Mutex<Option<(Update, PathBuf)>>,
    /// What the pages are told. Nothing, while there is no newer version.
    told: Mutex<Value>,
    looking: AtomicBool,
}

struct Texts {
    ready: &'static str,
    ready_detail: &'static str,
    now: &'static str,
    later: &'static str,
    latest: &'static str,
    unreachable: &'static str,
    not_installed: &'static str,
}

const ENGLISH: Texts = Texts {
    ready: "Mixto Lab {version} is ready",
    ready_detail: "It takes a few seconds. Your data stay as they are.",
    now: "Restart now",
    later: "On closing",
    latest: "You have the latest version, {version}.",
    unreachable: "It was not possible to check for updates. Try again later.",
    not_installed:
        "Mixto Lab {version} could not be installed, and you still have the version before.",
};

const SPANISH: Texts = Texts {
    ready: "Mixto Lab {version} está lista",
    ready_detail: "Toma unos segundos. Tus datos quedan igual.",
    now: "Reiniciar ahora",
    later: "Al cerrar",
    latest: "Tienes la última versión, la {version}.",
    unreachable: "No se pudo buscar actualizaciones. Vuelve a intentarlo más tarde.",
    not_installed: "No se pudo instalar Mixto Lab {version}. Sigues con la versión anterior.",
};

fn texts() -> &'static Texts {
    if crate::in_spanish() {
        &SPANISH
    } else {
        &ENGLISH
    }
}

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_folder(app)?.join("updates"))
}

/// What went well or badly, with the rest of the logs of the installation.
fn note(app: &AppHandle, what: &str) {
    let Ok(data) = crate::data_folder(app) else {
        return;
    };
    let logs = data.join("logs");
    let _ = fs::create_dir_all(&logs);
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    let file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(logs.join("updates.log"));
    if let Ok(mut file) = file {
        let _ = writeln!(file, "{seconds} {what}");
    }
}

/// Tells the page what there is. It goes as JSON, so nothing in it can be read as code.
pub fn show(app: &AppHandle) {
    let told = app.state::<Updates>().told.lock().expect("told").clone();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(format!(
            "window.mixtoUpdate = {told}; window.dispatchEvent(new Event('mixto-update'))"
        ));
    }
}

fn tell(app: &AppHandle, what: Value) {
    *app.state::<Updates>().told.lock().expect("told") = what;
    show(app);
}

/// What a page needs to know of a version. Without `percent`, it is ready.
fn about(update: &Update, percent: Option<u64>) -> Value {
    json!({
        "version": update.version,
        "current": update.current_version,
        "percent": percent,
        // Written by us in `news.json`, but it does not travel in the signature: the page takes it as text.
        "news": update.raw_json["news"],
    })
}

/// A page asked for it. Without a version waiting there is nothing to restart for.
pub fn restart(app: &AppHandle) {
    let waiting = app
        .state::<Updates>()
        .ready
        .lock()
        .expect("ready")
        .is_some();
    if waiting {
        app.request_restart();
    }
}

/// It hangs from the window. On its own it is not shown at all if the person is in another app.
fn message(app: &AppHandle, text: String) -> MessageDialogBuilder<tauri::Wry> {
    let message = app.dialog().message(text);
    match app.get_webview_window("main") {
        Some(window) => message.parent(&window),
        None => message,
    }
}

fn say(app: &AppHandle, text: String, kind: MessageDialogKind) {
    message(app, text)
        .title("Mixto Lab")
        .kind(kind)
        .show(|_| {});
}

/// Leaves in the folder only the package that is of use: each one weighs what the whole app does.
fn clear_but(folder: &Path, keep: Option<&Path>) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if Some(entry.path().as_path()) != keep {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Brings the newer version, if there is one. What was already brought is not brought again.
async fn bring(app: &AppHandle) -> Result<Option<(Update, PathBuf)>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| e.to_string())?;
    let folder = folder(app)?;
    let Some(update) = found else {
        clear_but(&folder, None);
        return Ok(None);
    };
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    // The version has been read as one, so it cannot be a path.
    let package = folder.join(format!("{}.tar.gz", update.version));
    if fs::read(&package).is_ok_and(|bytes| update.verify(&bytes).is_ok()) {
        clear_but(&folder, Some(&package));
        return Ok(Some((update, package)));
    }
    tell(app, about(&update, Some(0)));
    let (mut here, mut said) = (0, 0);
    let bytes = update
        .download(
            |piece, whole| {
                here += piece as u64;
                let percent = whole.map_or(0, |whole| (here * 100 / whole.max(1)).min(100));
                if percent != said {
                    said = percent;
                    tell(app, about(&update, Some(percent)));
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    // Whole or not at all: a cut halfway does not leave half a package with the good name.
    let part = package.with_extension("part");
    fs::write(&part, &bytes).map_err(|e| e.to_string())?;
    fs::rename(&part, &package).map_err(|e| e.to_string())?;
    // Only now: until this one was whole, the one from before was the one that waited to be installed.
    clear_but(&folder, Some(&package));
    note(app, &format!("{} is here", update.version));
    Ok(Some((update, package)))
}

fn offer(app: &AppHandle, version: &str) {
    let texts = texts();
    let restarting = app.clone();
    message(app, texts.ready_detail.into())
        .title(texts.ready.replace("{version}", version))
        .buttons(MessageDialogButtons::OkCancelCustom(
            texts.now.into(),
            texts.later.into(),
        ))
        .show(move |now| {
            if now {
                restarting.request_restart();
            }
        });
}

/// Looks for a newer version. Whoever asked for it from the menu always gets an answer. On its own it is the
/// page that says it; only if the installation did not open is there a message, once for each version.
async fn look(app: &AppHandle, asked: bool) {
    let updates = app.state::<Updates>();
    if updates.looking.swap(true, Ordering::SeqCst) {
        return;
    }
    let brought = bring(app).await;
    updates.looking.store(false, Ordering::SeqCst);
    match brought {
        Ok(Some((update, package))) => {
            let version = update.version.clone();
            let what = about(&update, None);
            let before = updates
                .ready
                .lock()
                .expect("ready")
                .replace((update, package));
            // After leaving it ready: the button that this shows already has something to restart for.
            tell(app, what);
            let is_new = before.is_none_or(|(before, _)| before.version != version);
            if asked || (is_new && !crate::is_open(app)) {
                offer(app, &version);
            }
        }
        Ok(None) => {
            tell(app, Value::Null);
            if asked {
                let version = app.package_info().version.to_string();
                let text = texts().latest.replace("{version}", &version);
                say(app, text, MessageDialogKind::Info);
            }
        }
        Err(reason) => {
            note(app, &reason);
            // What did not arrive stops being announced, and what was already here still is.
            let waiting = updates
                .ready
                .lock()
                .expect("ready")
                .as_ref()
                .map_or(Value::Null, |(update, _)| about(update, None));
            tell(app, waiting);
            if asked {
                say(app, texts().unreachable.into(), MessageDialogKind::Warning);
            }
        }
    }
}

/// Puts the version that is ready in the place of this one. With everything already stopped: the database
/// and the server run from the folder that is about to be replaced.
pub fn install(app: &AppHandle) {
    let ready = app.state::<Updates>().ready.lock().expect("ready").take();
    let Some((update, package)) = ready else {
        return;
    };
    let done = fs::read(&package)
        .map_err(|e| e.to_string())
        .and_then(|bytes| update.install(bytes).map_err(|e| e.to_string()));
    match done {
        Ok(()) => note(app, &format!("{} is in place", update.version)),
        Err(reason) => {
            note(
                app,
                &format!("{} was not installed: {reason}", update.version),
            );
            // The window is no longer there to say so: it is said on opening again.
            let _ = fs::write(package.with_file_name("failed"), &update.version);
        }
    }
}

fn say_if_it_failed(app: &AppHandle) {
    let Ok(failed) = folder(app).map(|folder| folder.join("failed")) else {
        return;
    };
    if let Ok(version) = fs::read_to_string(&failed) {
        let _ = fs::remove_file(&failed);
        let text = texts().not_installed.replace("{version}", version.trim());
        say(app, text, MessageDialogKind::Warning);
    }
}

/// The person asked from the menu.
pub fn look_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { look(&app, true).await });
}

pub fn keep_looking(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        say_if_it_failed(&app);
        thread::sleep(FIRST_LOOK);
        loop {
            tauri::async_runtime::block_on(look(&app, false));
            thread::sleep(BETWEEN_LOOKS);
        }
    });
}
