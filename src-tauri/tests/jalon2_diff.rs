use std::fs;
use std::path::Path;
use std::process::Command;
use tempfile::TempDir;
use vedr::Repository;
use vedr::session::{Request, Session};

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("/usr/bin/git")
        .current_dir(root)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

#[test]
fn commit_details_tree_files_diff_options_file_content_and_restore_from_commit() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Alice Dev"]);
    git(root, &["config", "user.email", "alice@affluences.com"]);
    git(root, &["config", "commit.gpgsign", "false"]);

    fs::create_dir_all(root.join("src/auth")).unwrap();
    let v1 = (1..=30)
        .map(|i| format!("export const line{i} = {i};"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(root.join("src/auth/session.ts"), &v1).unwrap();
    // Minimal 1x1 PNG
    let png_bytes: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52,
    ];
    fs::write(root.join("logo.png"), png_bytes).unwrap();
    git(root, &["add", "."]);
    git(
        root,
        &[
            "commit",
            "-m",
            "Initial auth module\n\nDetailed commit body paragraph.",
        ],
    );
    let c1 = git(root, &["rev-parse", "HEAD"]);

    // Commit 2: whitespace-only change on line 2 + real change on line 25
    let v2 = v1
        .replace("export const line2 = 2;", "export const line2   =   2;")
        .replace("export const line25 = 25;", "export const line25 = 999;");
    fs::write(root.join("src/auth/session.ts"), &v2).unwrap();
    git(root, &["commit", "-am", "Adjust line 25 and spacing"]);
    let c2 = git(root, &["rev-parse", "HEAD"]);

    let repo = Repository::open(root).unwrap();
    let details = repo.commit_details(&c1).unwrap();
    assert_eq!(details.author_email, "alice@affluences.com");
    assert_eq!(details.subject, "Initial auth module");
    assert_eq!(details.body, "Detailed commit body paragraph.");

    let tree = repo.tree_files(&c2).unwrap();
    assert_eq!(tree.len(), 2);
    let session_file = tree
        .iter()
        .find(|f| f.path == "src/auth/session.ts")
        .unwrap();
    let png_file = tree.iter().find(|f| f.path == "logo.png").unwrap();

    // Default patch shows both line2 whitespace and line25
    let normal = repo
        .patch_with_options(Some(&c1), &c2, &session_file.key, None, false, Some(3))
        .unwrap();
    assert!(normal.contains("line2   =   2"));
    assert!(normal.contains("line25 = 999"));

    // Ignore whitespace hides line2
    let no_ws = repo
        .patch_with_options(Some(&c1), &c2, &session_file.key, None, true, Some(3))
        .unwrap();
    assert!(!no_ws.contains("line2   =   2"));
    assert!(no_ws.contains("line25 = 999"));

    // Expanded context includes line10
    let expanded = repo
        .patch_with_options(Some(&c1), &c2, &session_file.key, None, true, Some(25))
        .unwrap();
    assert!(expanded.contains("export const line10 = 10;"));

    // FileContent reads both text and base64 PNG image
    let text_content = repo.file_content(Some(&c1), &session_file.key).unwrap();
    assert!(!text_content.binary);
    assert_eq!(text_content.lines, 30);
    let img_content = repo.file_content(Some(&c1), &png_file.key).unwrap();
    assert!(img_content.binary);
    assert!(
        img_content
            .image_data_url
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );

    // Restore from historical commit c1 via Session
    let session = Session::default();
    let opened = session.open(root).unwrap();
    session
        .request(
            opened.session,
            Request::RestoreCommitFile {
                id: c1.clone(),
                key: session_file.key.clone(),
            },
        )
        .unwrap();
    assert_eq!(
        fs::read_to_string(root.join("src/auth/session.ts")).unwrap(),
        v1
    );
}

#[test]
fn file_actions_validate_both_snapshots_and_exclude_links_and_git_metadata() {
    use std::os::unix::fs::symlink;
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Vedr"]);
    git(root, &["config", "user.email", "test@example.invalid"]);
    fs::write(root.join("old name"), "contents").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-m", "initial"]);
    let from = git(root, &["rev-parse", "HEAD"]);
    git(root, &["mv", "old name", "new name"]);
    git(root, &["commit", "-m", "rename"]);
    let to = git(root, &["rev-parse", "HEAD"]);
    let session = Session::default();
    let id = session.open(root).unwrap().session;
    let key = |name: &str| {
        name.as_bytes().iter().fold(String::new(), |mut hex, byte| {
            use std::fmt::Write;
            write!(hex, "{byte:02x}").unwrap();
            hex
        })
    };
    let exists = |name| {
        session
            .request(id, Request::LocalFileExists { key: key(name) })
            .unwrap()
    };
    symlink(root.join(".git"), root.join("alias")).unwrap();
    symlink(root.join("new name"), root.join("link")).unwrap();
    assert_eq!(exists("new name"), true);
    for name in [
        "old name",
        ".git/config",
        "alias/config",
        "link",
        "../outside",
    ] {
        assert_eq!(exists(name), false);
    }
    let diff = |old_key| {
        session.request(
            id,
            Request::ExternalDiff {
                from: Some(from.clone()),
                to: Some(to.clone()),
                key: key("new name"),
                old_key,
            },
        )
    };
    assert!(diff(None).is_err());
    diff(Some(key("old name"))).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("new name")).unwrap(),
        "contents"
    );
}
