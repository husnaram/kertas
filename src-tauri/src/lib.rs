#[cfg(target_os = "linux")]
mod appimage;
mod cli;
mod dock;
mod files;
mod folder;
mod fonts;
mod gitignore;
mod index;
mod launch;
mod media;
mod menu;
mod multiwindow;
mod publish;
mod recovery;
mod search;
mod slow;
mod state;
mod sync;
mod tags;
mod tasks;
mod titles;
mod tree;
mod typst_doc;
mod typst_math;
mod vault_meta;
mod watcher;
mod wiki;
mod window;

#[cfg(test)]
mod tests;

use std::path::Path;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything else: it may start the program again.
    #[cfg(target_os = "linux")]
    appimage::prefer_system_wayland();

    let builder = tauri::Builder::default();

    // First of the plugins, which is what it asks for: a second `nuza` is
    // stopped before it sets anything else up, and its arguments come here.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        let target = cli::target_from_args(&args, Path::new(&cwd));
        let app = app.clone();
        // Off the thread the arguments arrive on: opening a window from the
        // thread that pumps the event loop can wait on itself.
        std::thread::spawn(move || match target {
            // To the window that has it, or one with nothing open, or a new one.
            Some(target) => multiwindow::open_path(&app, target),
            // Plain `nuza`: the person has just run the command, and wants to
            // see the app.
            None => multiwindow::raise_recent(&app),
        });
    }));

    let builder = builder
        // Before any window exists to be told about them.
        .manage(multiwindow::Recent::default())
        .manage(multiwindow::Quit::default())
        .manage(multiwindow::ShuttingDown::default())
        .manage(state::LaunchTarget::default())
        .manage(sync::SyncManager::default())
        // A note's images and video, served against the open folder rather
        // than against a list of every folder ever opened.
        .register_asynchronous_uri_scheme_protocol(
            media::MEDIA_PROTOCOL,
            |context, request, responder| {
                let app_handle = context.app_handle().clone();
                // Which window asked decides which folder the file may come from.
                let label = context.webview_label().to_string();
                // Off the main thread for the same reason the commands are:
                // this reads a file, and a video asks for a great many of
                // these while the window is trying to draw.
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(media::serve_media(&app_handle, &label, &request));
                });
            },
        )
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            files::warm_trash();

            // Empty until a folder is opened, which is also what makes every
            // filesystem command refuse until then.
            app.manage(state::Windows::default());

            // What `nuza <path>` started this run on, if it did. Read here, not
            // by the window, so it does not depend on who asks first.
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let launched = std::env::current_dir()
                .ok()
                .and_then(|cwd| cli::target_from_args(&std::env::args().collect::<Vec<_>>(), &cwd));
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let launched: Option<cli::OpenTarget> = None;
            if let Some(target) = launched.clone() {
                app.state::<state::LaunchTarget>()
                    .queue(multiwindow::MAIN_WINDOW, target);
            }

            // Recent vaults in the Dock icon's menu.
            #[cfg(target_os = "macos")]
            dock::install(app.handle());

            // The main window, built here rather than from the config file so
            // its webview can be given a configuration first - see
            // `window::full_rate_configuration`.
            multiwindow::build_main_window(app.handle())?;

            // A window without a backdrop is a window that paints itself
            // opaque - the frontend already handles that, and it is not worth
            // refusing to start over.
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window::apply_transparency(&window, true) {
                    log::warn!("no window backdrop on this platform: {}", error);
                }
            }

            // The windows the last run ended with, brought back: the first on
            // the main window, the rest beside it.
            multiwindow::restore_windows(app.handle(), launched.as_ref());

            // Edits kept for notes that have since been deleted are let go of,
            // once they are old enough that nobody is coming back for them.
            recovery::prune_in_background(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(true) => {
                window
                    .state::<multiwindow::Recent>()
                    .focused(window.label());
            }
            // The last one closing is the app being left; the windows are
            // written down before the first of them goes.
            tauri::WindowEvent::CloseRequested { .. } => {
                multiwindow::window_closing(window.app_handle());
            }
            // The window's folder goes with it, and its watcher with that.
            tauri::WindowEvent::Destroyed => {
                multiwindow::window_gone(window.app_handle(), window.label());
            }
            _ => {}
        })
        .plugin(tauri_plugin_opener::init());

    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(menu::build_menu)
        .on_menu_event(menu::on_menu_event);

    builder
        .invoke_handler(tauri::generate_handler![
            files::save_file_picker,
            folder::load_folder_picker,
            folder::open_folder,
            folder::list_folder,
            folder::list_managed_vaults,
            folder::open_named_vault,
            files::read_file,
            files::read_file_bytes,
            files::existing_files,
            files::file_times,
            files::open_with_system,
            search::search_contents,
            search::list_files,
            wiki::list_wiki_links,
            search::list_tags,
            tags::set_note_tags,
            vault_meta::get_vault_pins,
            vault_meta::set_vault_pins,
            vault_meta::merge_vault_pins,
            vault_meta::get_vault_dictionary,
            vault_meta::add_vault_dictionary_word,
            vault_meta::merge_vault_dictionary,
            search::list_titles,
            search::list_note_previews,
            launch::take_launch_target,
            launch::cli_status,
            launch::install_cli,
            launch::uninstall_cli,
            files::duplicate_entry,
            files::copy_entry,
            multiwindow::open_single_note_window,
            dock::set_dock_vaults,
            multiwindow::close_or_hide_window,
            files::write_file,
            media::write_media,
            media::pick_and_attach_images,
            recovery::keep_recovery,
            recovery::take_recovery,
            recovery::drop_recovery,
            files::create_file,
            files::create_note,
            files::create_folder,
            files::rename_entry,
            files::move_entry,
            files::delete_entry,
            files::list_trash,
            files::restore_entry,
            files::empty_trash,
            fonts::list_system_fonts,
            multiwindow::open_new_window,
            multiwindow::open_note_in_new_window,
            multiwindow::window_ready_to_quit,
            window::set_transparency,
            window::print_page,
            menu::set_close_tab_shortcut,
            typst_math::render_typst_math,
            typst_doc::compile_typst_pdf,
            typst_doc::export_typst_pdf,
            typst_doc::export_generated_pdf,
            publish::publish_get_config,
            publish::publish_save_config,
            publish::publish_copy_from_sync,
            publish::publish_test_connection,
            publish::publish_list_notes,
            publish::publish_note,
            publish::publish_unpublish_note,
            sync::sync_get_config,
            sync::sync_save_config,
            sync::sync_disconnect,
            sync::sync_get_status,
            sync::sync_test_connection,
            sync::sync_now,
            sync::sync_export_pairing,
            sync::sync_import_pairing,
            sync::sync_connect_remote_vault
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|#[allow(unused_variables)] app, event| match event {
            // The Dock icon clicked with every window hidden - the main one
            // put away by mod+W - brings the last one used back.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => multiwindow::raise_recent(app),
            _ => {}
        });
}
