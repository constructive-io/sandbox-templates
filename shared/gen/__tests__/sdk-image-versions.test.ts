import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { emitter } from '../emitters/tanstack.ts';
import type { MetaTable } from '../meta-ir.ts';
import { runGen } from '../run.ts';

const column = (name: string, pgType: string, gqlType: string, extra: object = {}) => ({
	name,
	columnName: name,
	isNotNull: name === 'id' || name === 'name',
	hasDefault: name === 'id',
	isPrimaryKey: name === 'id',
	isForeignKey: false,
	type: { pgType, gqlType, isArray: false },
	...extra,
});
const file = (kind: string) => ({ file: { kind, isMultiple: false, filesType: null, bucketKey: 'images', isPublic: null } });

const GUESTS = {
	name: 'Guest',
	tableName: 'guests',
	query: { all: 'guests', create: 'createGuest', update: 'updateGuest', delete: 'deleteGuest' },
	inflection: { tableType: 'Guest', filterType: 'GuestFilter' },
	constraints: { primaryKey: { name: 'pk', fields: [{ name: 'id' }] }, unique: [], foreignKeys: [] },
	relations: { belongsTo: [], hasMany: [], hasOne: [], manyToMany: [] },
	fields: [
		column('id', 'uuid', 'UUID'),
		column('name', 'text', 'String'),
		column('photo', 'image', 'JSON', file('image')),
		column('waiver', 'upload', 'JSON', file('upload')),
	],
} as unknown as MetaTable;

/** The guests config generated beside an SDK whose Guest type has `fields`. */
function guestsConfig(fields: string): string {
	const root = mkdtempSync(join(tmpdir(), 'gen-image-versions-'));
	const sdk = join(root, emitter.sdkInputTypes!);
	mkdirSync(dirname(sdk), { recursive: true });
	writeFileSync(sdk, `export interface Guest {\n  id: string;\n  photo?: ConstructiveInternalTypeImage | null;\n${fields}}\n`);
	runGen({ root, emitter, tables: [GUESTS] });
	return readFileSync(join(root, 'src/resources/guests.ts'), 'utf8');
}

describe('rendered image sizes', () => {
	it('reads an image field’s sizes with its row when the API serves them', () => {
		const config = guestsConfig('  photoUrl?: string | null;\n  photoVersions?: FileVersion[] | null;\n  waiverVersions?: FileVersion[] | null;\n');
		assert.match(config, /photoVersions: \{\s*select: \{\s*width: true,\s*height: true,\s*url: true,?\s*\},?\s*\}/);
		assert.match(config, /photo: \{[^}]*fileField\(\{[^}]*versionsField: 'photoVersions'/s);
		assert.doesNotMatch(config, /waiverVersions/, 'only images have rendered sizes');
	});

	it('leaves them out for an API that does not serve them, since naming an unknown field fails the whole list', () => {
		assert.doesNotMatch(guestsConfig(''), /Versions/);
	});

	it('leaves out a column of the app that only has the name', () => {
		assert.doesNotMatch(guestsConfig('  photoVersions?: string | null;\n'), /photoVersions/);
	});
});
