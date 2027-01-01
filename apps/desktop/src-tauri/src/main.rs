// The desktop window of Mixto Lab. It launches the whole installation that travels inside the app
// (`runtime/main.mjs`: Postgres, server and scheduler), shows how it is going and, once it is
// ready, opens it in the same window. On closing, it stops everything.
//
// The pages come from the installation and not from the app, so they are treated as any website: no
// command of this program is within their reach (there is no capability for them). They are told how a
// newer version is going, and the only thing they can ask for is restarting to put it in place.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod menu;
mod updates;

use std::{
    env,
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

use serde_json::Value;
use tauri::{
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

/// How long everything is given to stop by itself before it is cut.
const STOP_TIMEOUT: Duration = Duration::from_secs(30);

/// The process that looks after the installation. Closing its stdin is how it is asked to stop.
#[derive(Default)]
struct Installation(Mutex<Option<(Child, Option<ChildStdin>)>>);

/// Where the installation answers, once it is known: the only place this window can go to.
#[derive(Default)]
struct Address(Mutex<Option<Url>>);

fn is_ours(app: &AppHandle, url: &Url) -> bool {
    if url.scheme() == "tauri"
        || url.host_str() == Some("tauri.localhost")
        || url.as_str() == "about:blank"
    {
        return true;
    }
    let address = app.state::<Address>();
    let address = address.0.lock().expect("address");
    address
        .as_ref()
        .is_some_and(|ours| ours.origin() == url.origin())
}

/// Whether the window shows the installation, and not the page that waits for it.
fn is_open(app: &AppHandle) -> bool {
    app.state::<Address>().0.lock().expect("address").is_some()
}

/// What is not of the installation opens in the person's browser. Only web and mail addresses: a page
/// cannot make the computer open anything else.
fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

/// `report.xlsx`, or `report (2).xlsx` if there is one already: a download never replaces a file.
fn free_name(wanted: PathBuf) -> PathBuf {
    let stem = wanted
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let extension = wanted
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut free = wanted.clone();
    let mut number = 2;
    while free.exists() {
        free = wanted.with_file_name(format!("{stem} ({number}){extension}"));
        number += 1;
    }
    free
}

fn open_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let (navigating, opening) = (app.clone(), app.clone());
    // Whoever has the app sees at once that this one is a trial, and not theirs without their data.
    let title = match env::var_os("MIXTO_DESKTOP_DATA") {
        Some(_) if in_spanish() => "Mixto Lab · prueba, con otros datos",
        Some(_) => "Mixto Lab · trial, with other data",
        None => "Mixto Lab",
    };
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1360.0, 880.0)
        .min_inner_size(380.0, 560.0)
        // Each page that opens starts out knowing nothing.
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished {
                updates::show(window.app_handle());
            }
        })
        .on_navigation(move |url| {
            if url.as_str() == updates::RESTART {
                updates::restart(&navigating);
                return false;
            }
            let ours = is_ours(&navigating, url);
            if !ours {
                open_outside(&navigating, url);
            }
            ours
        })
        .on_new_window(move |url, _| {
            if is_ours(&opening, &url) {
                if let Some(window) = opening.get_webview_window("main") {
                    let _ = window.navigate(url);
                }
            } else {
                open_outside(&opening, &url);
            }
            NewWindowResponse::Deny
        })
        .on_download(|webview, event| {
            match event {
                DownloadEvent::Requested { destination, .. } => {
                    if let (Ok(folder), Some(name)) =
                        (webview.path().download_dir(), destination.file_name())
                    {
                        *destination = free_name(folder.join(name));
                    }
                }
                DownloadEvent::Finished {
                    path: Some(path),
                    success: true,
                    ..
                } => {
                    let _ = webview.opener().reveal_item_in_dir(path);
                }
                _ => {}
            }
            true
        })
        .build()
}

/// Tells the waiting page something. It goes as JSON, so nothing in it can be read as code.
fn tell(app: &AppHandle, message: &Value) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(format!("window.mixto?.({message})"));
    }
}

fn failed(app: &AppHandle, reason: &str) {
    tell(
        app,
        &serde_json::json!({ "event": "failed", "reason": reason }),
    );
}

/// The language of the computer, for what the program says itself: Spanish, or English for any other.
fn in_spanish() -> bool {
    sys_locale::get_locale().is_some_and(|locale| locale.to_lowercase().starts_with("es"))
}

/// Where everything of this installation lives. `MIXTO_DESKTOP_DATA` and `MIXTO_DESKTOP_RUNTIME` are for
/// trying the app without touching the data of whoever uses it.
fn data_folder(app: &AppHandle) -> Result<PathBuf, String> {
    match env::var_os("MIXTO_DESKTOP_DATA") {
        Some(folder) => Ok(PathBuf::from(folder)),
        None => app.path().app_data_dir().map_err(|e| e.to_string()),
    }
}

fn launch(app: &AppHandle) -> Result<(), String> {
    let resources = match env::var_os("MIXTO_DESKTOP_RUNTIME") {
        Some(folder) => PathBuf::from(folder),
        None => app
            .path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join("runtime"),
    };
    let data = data_folder(app)?;
    let node =
        resources
            .join("node")
            .join("bin")
            .join(if cfg!(windows) { "node.exe" } else { "node" });
    let mut child = Command::new(&node)
        .arg(resources.join("main.mjs"))
        .arg("--resources")
        .arg(&resources)
        .arg("--data")
        .arg(&data)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{}: {e}", node.display()))?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().ok_or("no output")?;
    *app.state::<Installation>().0.lock().expect("installation") = Some((child, stdin));

    let app = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let url = message["url"].as_str().and_then(|url| Url::parse(url).ok());
            match (message["event"].as_str(), url) {
                (Some("ready"), Some(url)) => {
                    *app.state::<Address>().0.lock().expect("address") = Some(url.clone());
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.navigate(url);
                    }
                }
                (Some("failed"), _) => {
                    // It may fail with a page of the installation in view: back to the waiting one.
                    if let Some(window) = app.get_webview_window("main") {
                        if app
                            .state::<Address>()
                            .0
                            .lock()
                            .expect("address")
                            .take()
                            .is_some()
                        {
                            let _ = window.navigate(Url::parse(WAITING_PAGE).expect("url"));
                            thread::sleep(Duration::from_millis(500));
                        }
                    }
                    tell(&app, &message);
                }
                _ => tell(&app, &message),
            }
        }
    });
    Ok(())
}

const WAITING_PAGE: &str = if cfg!(windows) {
    "http://tauri.localhost/"
} else {
    "tauri://localhost/"
};

fn stop(app: &AppHandle) {
    let taken = app
        .state::<Installation>()
        .0
        .lock()
        .expect("installation")
        .take();
    let Some((mut child, stdin)) = taken else {
        return;
    };
    // Whoever closes the app sees it close, even if the database is still putting its files away.
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    drop(stdin);
    let limit = Instant::now() + STOP_TIMEOUT;
    while Instant::now() < limit {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
}

fn main() {
    tauri::Builder::default()
        // First of all: a second launch only brings the window that is already open to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .menu(menu::build)
        .on_menu_event(|app, event| menu::chosen(app, event.id().as_ref()))
        .manage(Installation::default())
        .manage(Address::default())
        .manage(updates::Updates::default())
        .setup(|app| {
            open_window(app.handle())?;
            updates::keep_looking(app.handle());
            let app = app.handle().clone();
            thread::spawn(move || {
                // The page has to be there to be told how it is going.
                thread::sleep(Duration::from_millis(200));
                if let Err(reason) = launch(&app) {
                    failed(&app, &reason);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the window could not start")
        .run(|app, event| {
            match event {
                RunEvent::WindowEvent {
                    event: WindowEvent::Focused(true),
                    ..
                } => updates::came_back(app),
                RunEvent::Exit => {
                    stop(app);
                    updates::install(app);
                }
                _ => {}
            }
        });
}
