import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	attachmentStatusLabel,
	buildRagPrompt,
	contextForAttachment,
	createChatAttachment,
	formatAttachmentContext,
	loadAttachmentContexts,
	readyAttachments,
} from '../attachments.ts';

const file = { name: 'report.pdf', type: 'application/pdf', size: 2048 };

test('attachment state helpers label pending/ready/failed and only send ready files', () => {
	const attachment = createChatAttachment(file as File);
	assert.equal(attachment.status, 'pending');
	assert.equal(attachment.name, 'report.pdf');
	assert.equal(attachment.mimeType, 'application/pdf');
	assert.equal(attachmentStatusLabel('pending'), 'Uploading…');
	assert.equal(attachmentStatusLabel('ready'), 'Ready');
	assert.equal(attachmentStatusLabel('failed'), 'Failed');
	assert.deepEqual(
		readyAttachments([
			{ ...attachment, status: 'pending' },
			{ ...attachment, id: 'a2', status: 'ready', fileId: 'file-1' },
			{ ...attachment, id: 'a3', status: 'failed' },
		]).map((item) => item.id),
		['a2'],
	);
});

test('formatAttachmentContext labels artifacts and chunks with artifact ids', () => {
	const formatted = formatAttachmentContext(
		{ fileId: 'file-1', name: 'report.pdf', mimeType: 'application/pdf' },
		[
			{
				id: 'artifact-1',
				kind: 'text',
				name: '',
				status: 'READY',
				content: 'Revenue grew 42 percent.',
			},
		],
		[{ id: 'chunk-1', chunkIndex: 0, artifactId: 'artifact-1', content: 'Revenue grew 42 percent.' }],
	);
	assert.equal(formatted.source, 'artifacts');
	assert.equal(formatted.artifactId, 'artifact-1');
	assert.match(formatted.text, /\[Extracted artifact: text, artifactId=artifact-1\]/);
	assert.match(formatted.text, /\[Chunk #0, artifactId=artifact-1\]/);

	const pending = formatAttachmentContext({ fileId: 'file-2', name: 'scan.pdf', mimeType: 'application/pdf' }, [], []);
	assert.equal(pending.source, 'none');
	assert.match(pending.note ?? '', /No extracted text is ready/);
});

test('formatAttachmentContext truncates bounded context', () => {
	const formatted = formatAttachmentContext(
		{ fileId: 'file-1', name: 'long.txt', mimeType: 'text/plain' },
		[{ id: 'a1', kind: 'text', status: 'READY', content: 'x'.repeat(2000) }],
		[],
		{ maxChars: 1000 },
	);
	assert.equal(formatted.text.length < 1100, true);
	assert.match(formatted.text, /\.\.\.\[truncated\]/);
});

test('buildRagPrompt prepends attachment metadata and extracted context before the question', () => {
	const attachment = {
		...createChatAttachment(file as File),
		status: 'ready' as const,
		fileId: 'file-1',
		key: 'originals/file-1',
	};
	const failed = {
		...createChatAttachment({ name: 'bad.txt', type: 'text/plain', size: 1 } as File),
		id: 'att-failed',
		status: 'failed' as const,
		error: 'upload failed',
		localText: 'failed local text must not be included',
	};
	const built = buildRagPrompt('What grew?', [attachment, failed], [
		{
			fileId: 'file-1',
			name: 'report.pdf',
			mimeType: 'application/pdf',
			text: 'Revenue grew 42 percent.',
			source: 'artifacts',
			artifactId: 'artifact-1',
		},
	]);
	assert.match(
		built.prompt,
		/^\[Attached file: report\.pdf \(application\/pdf, fileId: file-1\)\]/,
	);
	assert.match(built.prompt, /source: extracted artifacts and chunks, artifactId: artifact-1/);
	assert.match(built.prompt, /Revenue grew 42 percent\./);
	assert.match(built.prompt, /Question: What grew\?$/);
	assert.match(built.prompt, /Attachment not included: bad\.txt failed to upload/);
	assert.doesNotMatch(built.prompt, /failed local text must not be included/);
	assert.match(built.systemPrompt ?? '', /attached file context/i);
	assert.deepEqual(built.attachmentSources, [
		{ name: 'report.pdf', fileId: 'file-1', artifactId: 'artifact-1', used: true },
	]);
});

test('contextForAttachment prefers extracted text, else bounded local text, else a note', () => {
	const local = contextForAttachment(
		{
			...createChatAttachment({ name: 'notes.txt', type: 'text/plain', size: 5 } as File),
			status: 'failed',
			localText: 'local text',
		},
		undefined,
	);
	assert.equal(local.source, 'local');
	assert.equal(local.text, 'local text');

	const none = contextForAttachment(
		{ ...createChatAttachment(file as File), status: 'ready', fileId: 'file-x' },
		{ text: '', source: 'none', note: 'No extracted text is ready' },
	);
	assert.equal(none.source, 'none');
	assert.match(none.note ?? '', /No extracted text is ready/);

	const metadataOnly = buildRagPrompt(
		'What is in it?',
		[{ ...createChatAttachment(file as File), status: 'ready', fileId: 'file-x' }],
		[{ ...none, name: 'report.pdf', mimeType: 'application/pdf' }],
	);
	assert.equal(metadataOnly.attachmentSources[0]?.used, false);
	assert.match(metadataOnly.prompt, /No extracted text is ready/);
});

test('loadAttachmentContexts reads tenant artifacts/chunks through typed storage queries', async () => {
	let tenantCalls = 0;
	let platformCalls = 0;
	const contexts = await loadAttachmentContexts({
		fileIds: ['file-1'],
		query: {
			async listTenant(fileId) {
				tenantCalls += 1;
				assert.equal(fileId, 'file-1');
				return {
					artifacts: [
						{
							id: 'artifact-1',
							kind: 'text',
							name: '',
							status: 'READY',
							content: 'Extracted body',
						},
					],
					chunks: [
						{ id: 'chunk-1', chunkIndex: 0, artifactId: 'artifact-1', content: 'Extracted body' },
					],
				};
			},
			async listPlatform() {
				platformCalls += 1;
				return { artifacts: [], chunks: [] };
			},
		},
	});
	const context = contexts.get('file-1');
	assert.equal(context?.source, 'artifacts');
	assert.equal(context?.artifactId, 'artifact-1');
	assert.match(context?.text ?? '', /Extracted body/);
	assert.equal(tenantCalls, 1);
	assert.equal(platformCalls, 0);
});

test('loadAttachmentContexts falls back independently to platform rows when tenant fails', async () => {
	let platformCalls = 0;
	const contexts = await loadAttachmentContexts({
		fileIds: ['file-p'],
		query: {
			async listTenant() {
				throw new Error('tenant table unavailable');
			},
			async listPlatform(fileId) {
				platformCalls += 1;
				assert.equal(fileId, 'file-p');
				return {
					artifacts: [
						{ id: 'p-artifact', kind: 'text', status: 'READY', content: 'Platform body' },
					],
					chunks: [],
				};
			},
		},
	});
	assert.equal(contexts.get('file-p')?.source, 'artifacts');
	assert.match(contexts.get('file-p')?.text ?? '', /Platform body/);
	assert.equal(platformCalls, 1);

	const none = await loadAttachmentContexts({
		fileIds: ['file-z'],
		query: {
			async listTenant() {
				throw new Error('missing');
			},
			async listPlatform() {
				throw new Error('missing');
			},
		},
	});
	assert.equal(none.get('file-z')?.source, 'none');
	assert.match(none.get('file-z')?.note ?? '', /No extracted artifacts or chunks/);
});
