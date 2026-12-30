mod agent;
mod doctor;
#[cfg(feature = "drive")]
mod drive;
mod engine;
mod error;
#[cfg(any(target_os = "linux", test))]
mod graphics;
mod images;
mod install;
mod menu;
mod paths;
mod pen;
mod project;
mod rescue;
mod settings;
mod shell;
mod update;

use tauri::{Manager, RunEvent, WebviewWindow, WindowEvent, webview::PageLoadEvent};

/// Many laptops have less room than the window asks for. Its edges would be out of reach.
fn fit(window: &WebviewWindow) {
    let (Ok(Some(monitor)), Ok(size)) = (window.current_monitor(), window.outer_size()) else { return };
    let room = monitor.work_area().size;
    if size.width > room.width || size.height > room.height {
        let _ = window.maximize();
    }
}

pub fn run() {
    #[cfg(target_os = "linux")]
    graphics::prepare();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| rescue::bring_back(webview.app_handle(), rescue::reload));
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(agent::Runs::default())
        .manage(engine::Jobs::default())
        .manage(project::Opened::default())
        .manage(menu::Leaving::default())
        .manage(rescue::Rescue::default())
        .manage(update::Updates::default())
        .menu(menu::build)
        .on_menu_event(|app, event| menu::forward(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                menu::leave(window.app_handle());
            }
        })
        .setup(|app| {
            let handle = app.handle();
            app.manage(settings::Store::open(handle).map_err(|e| e.message)?);
            pen::watch(handle);
            rescue::watch(handle);
            if let Some(window) = app.get_webview_window("main") {
                fit(&window);
            }
            #[cfg(feature = "drive")]
            drive::watch(handle);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // A page that loads again has lost track of everything it started.
            if payload.event() == PageLoadEvent::Started {
                let app = webview.app_handle();
                agent::stop_all(app);
                engine::stop_all(app);
                project::close_all(app);
            }
        })
        .invoke_handler(tauri::generate_handler![
            agent::agent_send,
            agent::agent_start,
            agent::agent_stop,
            doctor::doctor,
            doctor::open_login,
            engine::engine_cancel,
            engine::engine_prepare,
            engine::engine_run,
            images::image_try,
            install::install_tool,
            menu::leave_heard,
            project::library_list,
            project::project_close,
            project::project_create,
            project::project_files,
            project::project_import,
            project::project_open,
            project::project_read,
            project::project_save_as,
            project::project_trash,
            project::project_watch,
            project::project_write,
            project::read_picked,
            project::read_sample,
            rescue::rescue_news,
            settings::secret_delete,
            settings::secret_exists,
            settings::secret_set,
            settings::settings_get,
            settings::settings_set,
            shell::open_link,
            update::update_apply,
            update::update_fetch,
        ])
        .build(tauri::generate_context!())
        .expect("the app could not start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                agent::stop_all(app);
                engine::stop_all(app);
                #[cfg(target_os = "linux")]
                update::begin_anew(app);
            }
        });
}
