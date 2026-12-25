// Luanti
// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2026 The Luanti Contributors

// What client/web/workshop/editor.js uses of CodeMirror 6. Adding an export
// here means running `npm run build` in this directory and declaring it in
// client/web/workshop/codemirror.d.ts.

export {EditorState} from "@codemirror/state";
export {EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter,
	keymap, lineNumbers} from "@codemirror/view";
export {defaultKeymap, history, historyField, historyKeymap, indentWithTab} from "@codemirror/commands";
export {HighlightStyle, StreamLanguage, bracketMatching, indentOnInput, indentUnit,
	syntaxHighlighting} from "@codemirror/language";
export {autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord,
	completionKeymap, ifNotIn} from "@codemirror/autocomplete";
export {lintGutter, setDiagnostics} from "@codemirror/lint";
export {highlightSelectionMatches, search, searchKeymap} from "@codemirror/search";
export {lua} from "@codemirror/legacy-modes/mode/lua";
export {tags} from "@lezer/highlight";
