// Copy dist/ to ledo-extension/ (load unpacked) and zip it, so every build is ready to test.
import { cpSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";

rmSync("ledo-extension", { recursive: true, force: true });
rmSync("ledo-extension.zip", { force: true });
cpSync("dist", "ledo-extension", { recursive: true });
// bsdtar (Windows 10+, macOS) zips with -a; Git Bash puts GNU tar first on PATH, so call Windows tar by path.
const tar = process.platform === "win32" ? `${process.env.SystemRoot}\\System32\\tar.exe` : "tar";
execFileSync(tar, ["-a", "-cf", "ledo-extension.zip", "ledo-extension"]);
