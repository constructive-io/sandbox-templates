// Which image fields the API serves rendered sizes for, read from the generated SDK.
//
// The API adds `<field>Versions: [FileVersion!]` beside an image column. `_meta` doesn't list
// it and an older API doesn't have it, so only the generated types say whether a list may ask for it.

import type { AppModel } from './app-spec.ts';

const INTERFACE = /export interface (\w+) \{\n([\s\S]*?)\n\}/g;
const VERSIONS = /^\s*(\w+)\?: FileVersion\[\]/gm;

/** Names the sizes field on every image field whose type serves one. */
export function applyImageVersions(model: AppModel, inputTypes: string) {
	const served = new Map([...inputTypes.matchAll(INTERFACE)].map(([, type, body]) => [type, [...body!.matchAll(VERSIONS)].map(([, name]) => name)]));
	for (const ir of model.resources) {
		for (const field of ir.fields) {
			const versionsField = `${field.name}Versions`;
			if (field.input === 'image' && field.file && served.get(ir.typeName)?.includes(versionsField)) field.file.versionsField = versionsField;
		}
	}
}
