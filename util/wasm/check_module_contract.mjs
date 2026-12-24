// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// Keeps the two halves of the C++/JavaScript boundary in step. Fails when:
//
//  - C++ declares an `extern "C"` import (a `luanti_*` function it never
//    defines) that no client/web/library_*.js implements, or a library
//    implements one that C++ does not declare;
//  - such a function's `__sig` or parameter list differs from the C
//    declaration (a proxied call marshals the JavaScript parameter list, and
//    `__sig` says which arguments are pointers);
//  - inline JavaScript in C++ (EM_JS, EM_ASM) reads a `Module` member that
//    client/web/emscripten-module.d.ts does not declare. tsc cannot see those;
//    the libraries it does see, so it checks their reads itself.
//
// The linker only reports a missing function that is actually referenced, after
// a full WASM build; this runs in a second, by `npm run typecheck`. Plain
// Node, no dependencies:
//   node util/wasm/check_module_contract.mjs

import {readdirSync, readFileSync} from "node:fs";
import {dirname, join, relative} from "node:path";
import {fileURLToPath} from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const declarationFile = join(root, "client/web/emscripten-module.d.ts");
const libraryDir = join(root, "client/web");
const libraryName = /^library_.*\.js$/;
const cppRoots = ["src", "irr/src", "irr/include"];
const cppExtensions = /\.(?:c|cpp|h|hpp|mm)$/;
const importName = /^luanti_\w+$/;

/** Members of `interface LuantiModule { ... }` (one tab deep). */
function declaredMembers(text) {
	const lines = text.split("\n");
	const start = lines.findIndex((line) => line.startsWith("interface LuantiModule"));
	if (start < 0)
		throw new Error("interface LuantiModule not found in " + declarationFile);
	const members = new Set();
	for (let i = start + 1; i < lines.length && lines[i] !== "}"; i++) {
		const match = /^\t([A-Za-z_$][\w$]*)\??\s*[:(<]/.exec(lines[i]);
		if (match)
			members.add(match[1]);
	}
	return members;
}

/** Every C/C++ file under `dir`, skipping nothing: EM_JS can live anywhere. */
function* sourceFiles(dir) {
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const path = join(dir, entry.name);
		if (entry.isDirectory())
			yield* sourceFiles(path);
		else if (cppExtensions.test(entry.name))
			yield path;
	}
}

// Comments, preprocessor directives and literals are one token each, so that
// what they contain can neither declare anything nor unbalance the brackets.
const cppToken = new RegExp([
	/\/\/[^\n]*/,
	/\/\*[\s\S]*?\*\//,
	/^[ \t]*#(?:[^\n]*\\\r?\n)*[^\n]*/,
	/R"([^\s()\\]{0,16})\([\s\S]*?\)\1"/,
	/"(?:\\.|[^"\\\n])*"/,
	/'(?:\\.|[^'\\\n])*'/,
	/\d[\w.']*/,
	/[A-Za-z_]\w*/,
	/\S/,
].map((part) => part.source).join("|"), "gm");

function cppTokens(text) {
	return Array.from(text.matchAll(cppToken), (match) => match[0])
		.filter((token) => !/^(?:\/\/|\/\*|[ \t]*#)/.test(token));
}

/** Index of the bracket closing tokens[open], or the end of the file. */
function closing(tokens, open) {
	const [left, right] = [tokens[open], tokens[open] === "(" ? ")" : "}"];
	let depth = 0;
	for (let i = open; i < tokens.length; i++) {
		if (tokens[i] === left)
			depth++;
		else if (tokens[i] === right && --depth === 0)
			return i;
	}
	return tokens.length;
}

/** The `__sig` letter of a C type given as tokens, or null if unknown. */
function sigLetter(type) {
	if (type.some((t) => t === "*" || t === "&" || t === "["))
		return "p";
	const has = (...words) => words.some((word) => type.includes(word));
	if (has("double"))
		return "d";
	if (has("float"))
		return "f";
	if (has("int64_t", "uint64_t") || type.filter((t) => t === "long").length > 1)
		return "j";
	if (has("size_t", "uintptr_t", "intptr_t", "EMSCRIPTEN_WEBGL_CONTEXT_HANDLE"))
		return "p";
	if (has("void"))
		return "v";
	if (has("int", "bool", "char", "short", "long", "unsigned", "signed",
			"int8_t", "uint8_t", "int16_t", "uint16_t", "int32_t", "uint32_t"))
		return "i";
	return null;
}

/** Expected `__sig` of the declaration `statement`, naming tokens[at]. */
function signature(statement, at) {
	const params = [[]];
	let depth = 0;
	for (const token of statement.slice(at + 2, closing(statement, at + 1))) {
		if (token === "(" || token === "<")
			depth++;
		else if (token === ")" || token === ">")
			depth--;
		if (token === "," && depth === 0)
			params.push([]);
		else
			params[params.length - 1].push(token);
	}
	const list = params.filter((p) => p.length && p.join(" ") !== "void");
	const result = sigLetter(statement.slice(0, at).filter((t) => t !== "\"C\""));
	const letters = [result, ...list.map(sigLetter)];
	return {sig: letters.includes(null) ? null : letters.join(""), params: list.length};
}

/**
 * Finds the `extern "C"` declarations without a body in `tokens`, and adds
 * every function that has one to `defined`.
 */
function scanCpp(tokens, file, declared, defined) {
	for (let i = 0; i + 1 < tokens.length; i++) {
		if (!importName.test(tokens[i]) || tokens[i + 1] !== "(")
			continue;
		let after = closing(tokens, i + 1) + 1;
		while (tokens[after] === "const" || tokens[after] === "noexcept")
			after++;
		if (tokens[after] === "{")
			defined.add(tokens[i]);
	}

	const statement = (from, end) => {
		let i = from;
		while (i < end && tokens[i] !== ";" && tokens[i] !== "{")
			i++;
		const body = tokens[i] === "{";
		if (!body) {
			const words = tokens.slice(from, i);
			const at = words.findIndex((t, k) => importName.test(t) && words[k + 1] === "(");
			if (at >= 0)
				declared.push({name: words[at], file, ...signature(words, at)});
		}
		return (body ? closing(tokens, i) : i) + 1;
	};

	for (let i = 0; i + 2 < tokens.length; i++) {
		if (tokens[i] !== "extern" || tokens[i + 1] !== "\"C\"")
			continue;
		if (tokens[i + 2] !== "{") {
			statement(i + 2, tokens.length);
			continue;
		}
		const end = closing(tokens, i + 2);
		for (let next = i + 3; next < end;)
			next = statement(next, end);
	}
}

/** Name -> {sig, params, file} of every function the JS libraries export. */
function libraryFunctions() {
	const functions = new Map();
	for (const name of readdirSync(libraryDir).filter((n) => libraryName.test(n))) {
		const symbols = {};
		const add = (object) => Object.assign(symbols, object);
		// Only the top-level registration runs; no function body does.
		vm.runInNewContext(readFileSync(join(libraryDir, name), "utf8"), {
			LibraryManager: {library: symbols},
			addToLibrary: add,
			mergeInto: (target, object) => add(object),
		}, {filename: name});
		for (const [symbol, value] of Object.entries(symbols)) {
			// `$name` is internal to the JavaScript; `name__key` is metadata.
			if (symbol.startsWith("$") || /__\w+$/.test(symbol))
				continue;
			functions.set(symbol, {
				sig: symbols[symbol + "__sig"],
				params: value.length,
				file: join("client/web", name),
			});
		}
	}
	return functions;
}

const members = declaredMembers(readFileSync(declarationFile, "utf8"));
// `Module.name` and `Module["name"]` / `Module['name']`; the leading \b keeps
// `ModuleInfo` and friends out.
const access = /\bModule(?:\.([A-Za-z_$][\w$]*)|\s*\[\s*["']([^"']+)["']\s*\])/g;

const problems = [];
const declared = [];
const defined = new Set();
let references = 0;
for (const dir of cppRoots) {
	for (const path of sourceFiles(join(root, dir))) {
		const text = readFileSync(path, "utf8");
		const file = relative(root, path);
		if (text.includes("Module")) {
			text.split("\n").forEach((line, index) => {
				for (const match of line.matchAll(access)) {
					references++;
					const name = match[1] || match[2];
					if (!members.has(name))
						problems.push(`${file}:${index + 1}: Module.${name} is not declared in ` +
							relative(root, declarationFile));
				}
			});
		}
		if (text.includes("luanti_"))
			scanCpp(cppTokens(text), file, declared, defined);
	}
}

const library = libraryFunctions();
const imported = new Set();
for (const {name, file, sig, params} of declared) {
	if (defined.has(name))
		continue;
	imported.add(name);
	const js = library.get(name);
	if (!js) {
		problems.push(`${file}: extern "C" ${name}() is defined by no client/web/library_*.js`);
		continue;
	}
	if (sig === null)
		problems.push(`${file}: ${name}() has a C type that sigLetter() does not know`);
	else if (js.sig !== sig)
		problems.push(`${js.file}: ${name}__sig is ${JSON.stringify(js.sig)}, ` +
			`but ${file} declares "${sig}"`);
	if (js.params !== params)
		problems.push(`${js.file}: ${name} takes ${js.params} parameters, ` +
			`but ${file} declares ${params}`);
}
for (const [name, js] of library) {
	if (!imported.has(name))
		problems.push(`${js.file}: ${name} has no extern "C" declaration in C++`);
}

if (problems.length) {
	console.error("The C++/JavaScript boundary is out of step:\n");
	for (const line of problems)
		console.error("  " + line);
	console.error("\nChange the C declaration, the library function and, for a Module member,");
	console.error("`interface LuantiModule` together.");
	process.exit(1);
}
console.log(`Module contract: ${library.size} JS library functions match their C declarations; ` +
	`${references} Module references in C++, all declared (${members.size} members).`);
