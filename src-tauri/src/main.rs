#![windows_subsystem = "windows"]

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}},
};
use tauri::Manager;
use tokio::sync::oneshot;

type Reply = Result<Value, String>;
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

struct Service {
    child: Mutex<Child>,
    input: Mutex<ChildStdin>,
    pending: Pending,
    next: AtomicU64,
}

impl Service {
    fn start(dir: PathBuf) -> std::io::Result<Self> {
        let mut command = Command::new(dir.join(if cfg!(windows) { "node.exe" } else { "node" }));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.arg(dir.join("service.mjs"))
            .env("TAURI_MANAGER_EXE", std::env::current_exe()?)
            .env("TAURI_MANAGER_VERSION", env!("CARGO_PKG_VERSION"))
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let pending: Pending = Default::default();
        let replies = pending.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Ok(mut response) = serde_json::from_str::<Value>(&line) else { continue };
                let Some(id) = response["id"].as_u64() else { continue };
                if let Some(sender) = replies.lock().unwrap().remove(&id) {
                    let result = match response["error"].as_str() {
                        Some(message) => Err(message.to_owned()),
                        None => Ok(response["result"].take()),
                    };
                    let _ = sender.send(result);
                }
            }
            replies.lock().unwrap().clear();
        });
        Ok(Self { child: Mutex::new(child), input: Mutex::new(input), pending, next: AtomicU64::new(1) })
    }

    async fn request(&self, channel: &str, input: Value) -> Reply {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let body = json!({ "id": id, "channel": channel, "input": input });
        if let Err(e) = writeln!(self.input.lock().unwrap(), "{}", body) {
            self.pending.lock().unwrap().remove(&id);
            return Err(e.to_string());
        }
        rx.await.map_err(|_| "Background service stopped".to_string())?
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        if let Ok(child) = self.child.get_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
async fn dispatch(window: tauri::WebviewWindow, service: tauri::State<'_, Service>, channel: String, input: Value) -> Reply {
    let text = || input.as_str().ok_or_else(|| "Expected text".to_string());
    match channel.as_str() {
        "dialog:pick-codex-app-path" | "dialog:pick-launcher-directory" => {
            let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
            let file = if channel.ends_with("directory") {
                dialog.pick_folder().await
            } else {
                dialog.add_filter("Application", &["exe", "app"]).pick_file().await
            };
            Ok(json!(file.map(|f| f.path().to_owned())))
        }
        "shell:open-external" | "app:download-update" | "app:install-update" => {
            let url = if channel.starts_with("app:") {
                "https://github.com/JqyModi/codex-multi-launcher/releases/latest"
            } else { text()? };
            let parsed = tauri::Url::parse(url).map_err(|e| e.to_string())?;
            if !matches!(parsed.scheme(), "http" | "https") { return Err("Unsupported URL".into()) }
            open::that(parsed.as_str()).map_err(|e| e.to_string())?;
            Ok(json!({"ok":true}))
        }
        "shell:reveal-path" => {
            let path = std::fs::canonicalize(text()?).map_err(|e| e.to_string())?;
            let folder = if path.is_dir() { path.as_path() } else { path.parent().ok_or("Missing parent")? };
            open::that(folder).map_err(|e| e.to_string())?;
            Ok(json!({"ok":true}))
        }
        _ => {
            let result = service.request(&channel, input).await?;
            if channel == "subscription-auth:poll" && result["state"] == "authorized" {
                let _ = window.set_focus();
            }
            Ok(result)
        }
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().resource_dir()?.join("runtime");
            let service = Service::start(dir)?;
            if let Some(id) = std::env::args().find_map(|s| s.strip_prefix("--open-profile=").map(str::to_owned)) {
                if let Err(error) = tauri::async_runtime::block_on(service.request("profiles:open", json!(id))) {
                    rfd::MessageDialog::new().set_description(error).show();
                }
            }
            app.manage(service);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![dispatch])
        .run(tauri::generate_context!())
        .expect("Could not start Codex Multi Launcher");
}
