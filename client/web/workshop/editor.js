// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// @ts-check

// The code editor: CodeMirror 6 (codemirror.js, vendored) with Lua syntax,
// completion of the engine's API, and error marks. Knows nothing of mods.

import {EditorState, EditorView, HighlightStyle, StreamLanguage, autocompletion, bracketMatching,
	closeBrackets, closeBracketsKeymap, completeAnyWord, completionKeymap, defaultKeymap, drawSelection,
	highlightActiveLine, highlightActiveLineGutter, highlightSelectionMatches, history, historyField,
	historyKeymap, ifNotIn, indentOnInput, indentUnit, indentWithTab, keymap, lineNumbers, lintGutter, lua, search,
	searchKeymap, setDiagnostics, syntaxHighlighting, tags} from "./codemirror.js";

/** @typedef {{name: string, signature: string, info: string}} ApiFunction */

const theme = EditorView.theme({
	"&": {height: "100%", color: "#e6ece2", backgroundColor: "#0c140e", fontSize: "13px"},
	".cm-scroller": {fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", lineHeight: "1.5"},
	".cm-content": {caretColor: "#a6d85f"},
	".cm-cursor": {borderLeftColor: "#a6d85f"},
	".cm-gutters": {backgroundColor: "#0c140e", color: "#66755f", border: "0"},
	".cm-activeLine, .cm-activeLineGutter": {backgroundColor: "rgba(166, 216, 95, .07)"},
	"&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {backgroundColor: "rgba(110, 160, 220, .32) !important"},
	".cm-tooltip, .cm-panels": {backgroundColor: "#17251d", color: "#e6ece2", border: "1px solid rgba(202, 225, 201, .2)"},
	".cm-tooltip-autocomplete ul li[aria-selected]": {backgroundColor: "#2f5636", color: "#fff"},
	".cm-completionInfo": {maxWidth: "26rem"},
}, {dark: true});

const colors = HighlightStyle.define([
	{tag: tags.comment, color: "#7f917b", fontStyle: "italic"},
	{tag: tags.keyword, color: "#e59ad0"},
	{tag: [tags.string, tags.special(tags.string)], color: "#b9dd86"},
	{tag: [tags.number, tags.bool, tags.atom], color: "#f0b074"},
	{tag: [tags.standard(tags.variableName), tags.standard(tags.name)], color: "#86c7e8"},
]);

const luaLanguage = StreamLanguage.define(lua);

/**
 * @param {ApiFunction[]} functions
 * @returns {(context: any) => any} A CodeMirror completion source.
 */
export function apiCompletions(functions) {
	const options = functions.map((entry) => ({
		label: entry.name,
		type: "function",
		detail: entry.signature.slice(entry.name.length),
		info: entry.info || undefined,
	}));
	return (context) => {
		const word = context.matchBefore(/[A-Za-z_][\w.]*/);
		// After a colon it is a method, which the index does not have.
		if (!word || (word.from > 0 && context.state.sliceDoc(word.from - 1, word.from) === ":"))
			return null;
		return {from: word.from, options, validFor: /^[\w.]*$/};
	};
}

/**
 * @param {HTMLElement} parent
 * @param {{functions: () => ApiFunction[], onChange: () => void, onSave: () => void, onRun: () => void}} options
 */
export function createEditor(parent, options) {
	/** @type {((context: any) => any) | null} */
	let complete = null;
	const sources = [
		(/** @type {any} */ context) => {
			if (!complete && options.functions().length)
				complete = apiCompletions(options.functions());
			return complete ? complete(context) : null;
		},
		completeAnyWord,
	];
	const override = sources.map((source) => ifNotIn(["comment", "string"], source));

	/** @param {string} path */
	function extensions(path) {
		const isLua = path.endsWith(".lua");
		return [
			lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), history(), drawSelection(),
			indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches(),
			search({top: true}), lintGutter(), indentUnit.of("\t"), EditorState.tabSize.of(4),
			EditorView.contentAttributes.of({"aria-label": "Editing " + path}),
			syntaxHighlighting(colors), theme,
			isLua ? [luaLanguage, autocompletion({override})] : [],
			keymap.of([
				{key: "Mod-s", preventDefault: true, run: () => { options.onSave(); return true; }},
				{key: "Mod-Enter", preventDefault: true, run: () => { options.onRun(); return true; }},
				...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap,
				...completionKeymap, indentWithTab,
			]),
			EditorView.updateListener.of((/** @type {any} */ update) => {
				if (update.docChanged)
					options.onChange();
			}),
		];
	}

	const view = new EditorView({parent});

	return {
		view,
		text: () => /** @type {string} */ (view.state.doc.toString()),
		focus: () => view.focus(),

		/** Show a file's text, with a fresh undo history. @param {string} path @param {string} text */
		open(path, text) {
			view.setState(EditorState.create({doc: text, extensions: extensions(path)}));
		},

		/** Cursor, undo history and scroll position, as plain data. */
		snapshot() {
			return {state: view.state.toJSON({history: historyField}), scroll: view.scrollDOM.scrollTop};
		},

		/**
		 * Undo open()'s fresh start with a snapshot of the same text.
		 * @param {string} path
		 * @param {any} snapshot
		 */
		restore(path, snapshot) {
			if (!snapshot || snapshot.state.doc !== view.state.doc.toString())
				return;
			view.setState(EditorState.fromJSON(snapshot.state, {extensions: extensions(path)},
				{history: historyField}));
			view.requestMeasure({
				read: () => null,
				write: () => { view.scrollDOM.scrollTop = snapshot.scroll; },
			});
		},

		/** Mark a line as wrong and put the cursor there. @param {number} line @param {string} message */
		showError(line, message) {
			const at = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
			view.dispatch(setDiagnostics(view.state, [{from: at.from, to: at.to, severity: "error", message}]));
			view.dispatch({selection: {anchor: at.from},
				effects: EditorView.scrollIntoView(at.from, {y: "center"})});
		},

		clearErrors() {
			view.dispatch(setDiagnostics(view.state, []));
		},
	};
}
