import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

// Musti local brain: llama.cpp pinned by tag + commit, built from source
// for Android arm64 (CPU only) plus the tiny musti_llama shim. Mirrors the
// sherpa-onnx prepare step: artifacts land in a user cache, never in git.
export const llamaTag = "v1.2.0";
export const llamaCommit = "7b923e60af99239b876f33c192b736623ab573cf";
export const llamaCache = join(homedir(), ".cache/super-looi/llama-cpp");

const appDir = join(dirname(import.meta.filename), "..");
const shimSource = join(appDir, "native/llama/musti_llama.cpp");
const jniLibsDir = join(llamaCache, "android/jniLibs/arm64-v8a");
const stampPath = join(llamaCache, "android/.musti-llama-stamp");

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

function capture(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", ...options }).trim();
}

function resolveNdk() {
  const candidates = [];
  if (process.env.ANDROID_NDK_HOME) candidates.push(process.env.ANDROID_NDK_HOME);
  if (process.env.ANDROID_NDK_ROOT) candidates.push(process.env.ANDROID_NDK_ROOT);
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(homedir(), "Android/Sdk"),
    join(homedir(), "Library/Android/sdk"),
  ].filter(Boolean);
  for (const sdk of sdkRoots) {
    const ndkDir = join(sdk, "ndk");
    if (existsSync(ndkDir)) {
      for (const version of readdirSync(ndkDir).sort().reverse()) {
        candidates.push(join(ndkDir, version));
      }
    }
  }
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "build/cmake/android.toolchain.cmake"))) return candidate;
  }
  throw new Error("Android NDK not found; set ANDROID_NDK_HOME or install the NDK in the Android SDK");
}

function ensureSource() {
  const src = join(llamaCache, "src");
  if (!existsSync(join(src, ".git"))) {
    mkdirSync(llamaCache, { recursive: true });
    run("git", [
      "clone", "--depth", "1", "--branch", llamaTag,
      "https://github.com/ggml-org/llama.cpp", src,
    ]);
  }
  const head = capture("git", ["-C", src, "rev-parse", "HEAD"]);
  if (head !== llamaCommit) {
    throw new Error(`llama.cpp checkout is ${head}, expected pinned ${llamaCommit} (${llamaTag})`);
  }
  return src;
}

function stampValue() {
  const hash = createHash("sha256");
  hash.update(llamaCommit);
  hash.update(readFileSync(shimSource));
  return hash.digest("hex");
}

export async function prepareLlama(target = "android") {
  if (target !== "android") return llamaCache;
  const stamp = stampValue();
  if (
    existsSync(stampPath) &&
    readFileSync(stampPath, "utf8") === stamp &&
    existsSync(join(jniLibsDir, "libmusti-llama.so")) &&
    existsSync(join(jniLibsDir, "libllama.so"))
  ) {
    return llamaCache;
  }

  const src = ensureSource();
  const ndk = resolveNdk();
  const buildDir = join(llamaCache, "build-android");
  run("cmake", [
    "-S", src,
    "-B", buildDir,
    `-DCMAKE_TOOLCHAIN_FILE=${join(ndk, "build/cmake/android.toolchain.cmake")}`,
    "-DANDROID_ABI=arm64-v8a",
    "-DANDROID_PLATFORM=android-26",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DBUILD_SHARED_LIBS=ON",
    "-DLLAMA_BUILD_TESTS=OFF",
    "-DLLAMA_BUILD_EXAMPLES=OFF",
    "-DLLAMA_BUILD_SERVER=OFF",
    "-DLLAMA_BUILD_TOOLS=OFF",
    "-DLLAMA_CURL=OFF",
    "-DGGML_VULKAN=OFF",
    "-DGGML_OPENMP=OFF",
    "-DGGML_CPU_ALL_VARIANTS=ON",
    "-DGGML_BACKEND_DL=ON",
  ]);
  const jobs = process.env.LOOI_LLAMA_JOBS || "2";
  run("cmake", ["--build", buildDir, "--target", "llama", "-j", jobs]);

  mkdirSync(jniLibsDir, { recursive: true });
  const builtLibs = [];
  const collect = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name);
      if (name.isDirectory()) collect(path);
      else if (name.name.endsWith(".so")) builtLibs.push(path);
    }
  };
  collect(join(buildDir, "bin"));
  collect(join(buildDir, "src"));
  collect(join(buildDir, "ggml/src"));
  const staged = new Set();
  for (const lib of builtLibs) {
    const name = lib.split("/").pop();
    if (staged.has(name)) continue;
    staged.add(name);
    copyFileSync(lib, join(jniLibsDir, name));
  }
  if (!staged.has("libllama.so")) throw new Error("llama.cpp build produced no libllama.so");

  const hostTag = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  const clangxx = join(
    ndk, "toolchains/llvm/prebuilt", hostTag, "bin/aarch64-linux-android26-clang++",
  );
  run(clangxx, [
    "-O2", "-fPIC", "-shared", "-std=c++17", "-static-libstdc++",
    `-I${join(src, "include")}`,
    `-I${join(src, "ggml/include")}`,
    shimSource,
    `-L${jniLibsDir}`,
    "-lllama",
    "-lggml",
    "-ldl",
    `-Wl,-rpath,$ORIGIN`,
    "-o", join(jniLibsDir, "libmusti-llama.so"),
  ]);

  const strip = join(
    ndk, "toolchains/llvm/prebuilt", hostTag, "bin/llvm-strip",
  );
  for (const name of readdirSync(jniLibsDir).filter((n) => n.endsWith(".so"))) {
    run(strip, ["--strip-unneeded", join(jniLibsDir, name)]);
  }

  mkdirSync(dirname(stampPath), { recursive: true });
  writeFileSync(stampPath, stamp);
  return llamaCache;
}

if (process.argv[1] === import.meta.filename) {
  await prepareLlama(process.argv[2] || "android");
  console.log(`llama.cpp ${llamaTag} ready in ${jniLibsDir}`);
}
