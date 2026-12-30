/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { execFile as cpExecFile, spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { promisify } from "util";

import { fetchBuffer, fetchJson } from "@main/utils/http";

import { Updater } from ".";

function findSourceRoot() {
    let dir = __dirname;
    for (let i = 0; i < 6; i++) {
        if (existsSync(join(dir, ".git")) && existsSync(join(dir, "src", "userplugins"))) return dir;
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

const SOURCE_ROOT = findSourceRoot();

function requireSourceRoot() {
    if (!SOURCE_ROOT) throw new Error("当前是预构建包，没有源码仓库，无法在这里检查更新。请去 https://github.com/check134/Equicord-Plus/releases 下载最新版 zip，解压双击 install.bat 更新。");
    return SOURCE_ROOT;
}

const execFile = promisify(cpExecFile);

const UPDATE_REPO_URL = "https://github.com/check134/Equicord-Plus.git";
const UPDATE_BRANCH = "custom";

const isFlatpak = process.platform === "linux" && !!process.env.FLATPAK_ID;

if (process.platform === "darwin") process.env.PATH = `/usr/local/bin:${process.env.PATH}`;

function git(...args: string[]) {
    const opts = { cwd: requireSourceRoot() };

    if (isFlatpak) return execFile("flatpak-spawn", ["--host", "git", ...args], opts);
    else return execFile("git", args, opts);
}

async function getRepo() {
    return UPDATE_REPO_URL.replace(/\.git$/, "");
}

const RELEASES_URL = "https://github.com/check134/Equicord-Plus/releases";
let pendingInstallDir: string | null = null;

async function latestRelease() {
    const data: any = await fetchJson("https://api.github.com/repos/check134/Equicord-Plus/releases/latest", {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "Equicord-Plus-Updater" }
    });
    const asset = data.assets?.find((a: any) => a.name.endsWith(".zip"));
    if (!asset) throw new Error(`最新 Release 里没有 zip 包，请去 ${RELEASES_URL} 手动下载。`);
    return { tag: data.tag_name as string, name: (data.name || data.tag_name) as string, url: asset.browser_download_url as string };
}

async function calculateGitChanges() {
    if (!SOURCE_ROOT) {
        const rel = await latestRelease();
        return [{ hash: rel.tag, author: "check134", message: `预构建包更新 ${rel.name}（点更新将从 Releases 下载并安装）` }];
    }
    await git("fetch", UPDATE_REPO_URL, UPDATE_BRANCH);

    const res = await git("log", "HEAD...FETCH_HEAD", "--pretty=format:%an/%H/%s");

    const commits = res.stdout.trim();
    return commits ? commits.split("\n").map(line => {
        const [author, hash, ...rest] = line.split("/");
        return {
            hash, author,
            message: rest.join("/").split("\n")[0]
        };
    }) : [];
}

async function pull() {
    if (!SOURCE_ROOT) {
        const rel = await latestRelease();
        const dir = join(tmpdir(), `equicord-plus-${rel.tag}`);
        mkdirSync(dir, { recursive: true });
        const zipPath = join(dir, "update.zip");
        writeFileSync(zipPath, await fetchBuffer(rel.url, { headers: { "User-Agent": "Equicord-Plus-Updater" } }));
        if (process.platform === "win32") {
            await execFile("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${dir}' -Force`]);
        } else {
            await execFile("unzip", ["-o", zipPath, "-d", dir]);
        }
        if (!existsSync(join(dir, "install.bat")) && !existsSync(join(dir, "dist"))) throw new Error(`下载的更新包结构不对，请去 ${RELEASES_URL} 手动下载安装。`);
        pendingInstallDir = dir;
        return true;
    }
    const res = await git("pull", "--ff-only", UPDATE_REPO_URL, UPDATE_BRANCH);
    return res.stdout.includes("Fast-forward") || res.stdout.includes("Already up to date");
}

async function build() {
    if (!SOURCE_ROOT) {
        if (!pendingInstallDir) return true;
        const bat = join(pendingInstallDir, "install.bat");
        if (process.platform !== "win32" || !existsSync(bat)) throw new Error(`更新包已下载到 ${pendingInstallDir}，请手动运行里面的 install.bat，或去 ${RELEASES_URL} 下载。`);
        spawn("cmd", ["/c", "start", "", bat], { cwd: pendingInstallDir, detached: true, stdio: "ignore" }).unref();
        pendingInstallDir = null;
        return true;
    }
    const opts = { cwd: requireSourceRoot() };

    const command = isFlatpak ? "flatpak-spawn" : "node";
    const args = isFlatpak ? ["--host", "node", "scripts/build/build.mjs"] : ["scripts/build/build.mjs"];

    if (IS_DEV) args.push("--dev");

    const res = await execFile(command, args, opts);

    return !res.stderr.includes("Build failed");
}

const GitUpdater: Updater = {
    getRepo,
    listUpdates: calculateGitChanges,
    fetchUpdate: pull,
    applyUpdate: build
};

export default GitUpdater;
