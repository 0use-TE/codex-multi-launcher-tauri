# Tauri 2 Windows 客户端

在 Windows x64 上使用 Node.js 24、Rust MSVC、Windows SDK 和 WebView2。先用 npm ci --ignore-scripts 安装锁定的依赖。此构建仅使用 React、Lucide 和 esbuild，不需要下载 Electron 运行时。

```powershell
node scripts/build-tauri.mjs
node scripts/verify-tauri.mjs
cargo build --release --locked --manifest-path src-tauri/Cargo.toml
```

将 src-tauri/target/release 下的 codex-multi-launcher.exe 和同级 runtime 文件夹一起复制到目标目录。保持目录位置稳定，生成的桌面快捷方式记录了程序的完整路径。原有 Electron 快捷方式需在新程序里重新生成。

## 实现和兼容性

Rust 负责 WebView2 窗口、文件选择、外部链接、快捷方式参数和后台进程管理。React 通过 src/preload/tauri.js 发送命令。随程序分发的 Node 进程通过标准输入输出接收带请求编号的 JSON，复用原版的配置、加密存储、订阅、启动和 SQLite 同步代码。构建脚本会复制当前 Node 可执行文件，请使用可信的 Windows x64 Node 24。

现有配置依次从 APPDATA 下的 codex-profile-manager、Codex Profile Manager、Codex 多开助手目录识别。不会在启动时批量重写快捷方式。请先退出其他版本，避免并发修改同一份配置。测试脚本只使用隔离目录和模拟密钥。

此版本保留原 Electron 构建入口。更新按钮打开项目发布页，未接入 Tauri 签名更新。未验证 macOS、真实订阅付款或多实例并发写入。发布给其他用户之前还需处理签名和依赖许可随附文件。
