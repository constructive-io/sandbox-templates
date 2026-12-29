'use client';

/**
 * Persistent floating UI mounted inside the signed-in AppShell (for example,
 * a pinned-to-the-bottom AI chat popover). Edit this file instead of
 * `app-shell.tsx` or the layouts.
 *
 * Document chat grounded in the app database through the generated `ragQuery`
 * operation. Attachments upload through the generated app's scoped storage path
 * (`createFileField`), wait for storage confirmation, and their extracted
 * artifacts/chunks are appended to the ragQuery prompt with source labels
 * because `ragQuery` has no attachment argument yet.
 */
import * as React from 'react';

import { ArrowUpIcon, MessageCircleIcon, XIcon } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';

import {
	ChatContainer,
	ChatContainerContent,
	FileUpload,
	Message,
	MessageAvatar,
	MessageContent,
	PromptInput,
	PromptInputAction,
	PromptInputActions,
	PromptInputAttachment,
	PromptInputAttachments,
	PromptInputBody,
	PromptInputTextarea,
	ScrollButton,
	Source,
	Sources,
} from '@/components/ui/ai';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth/session';
import {
	attachmentStatusLabel,
	buildRagPrompt,
	contextForAttachment,
	createChatAttachment,
	formatBytes,
	pendingAttachments,
	readLocalAttachmentText,
	readyAttachments,
	resolveAttachmentSources,
	type AttachmentContext,
	type ChatAttachment,
} from '@/lib/chat/attachments';
import { db } from '@/lib/graphql/db';
import { describeError, RequestFailure } from '@/lib/graphql/errors';
import { createFileField } from '@/lib/resources/file-storage';
import { loadStorageAttachmentContexts } from '@/lib/chat/storage-context';
import { runtimeConfig } from '@/lib/runtime/config';

type RagSource = {
	content: string;
	similarity: number;
	tableName?: string | null;
	parentId?: string | null;
	artifactId?: string | null;
};

type AttachmentSource = { name: string; fileId: string; artifactId?: string; used: boolean };

type ChatMessage = {
	id: string;
	role: 'user' | 'assistant';
	text: string;
	at?: string;
	sources?: RagSource[];
	attachmentSources?: AttachmentSource[];
	attachments?: Array<Pick<ChatAttachment, 'id' | 'name' | 'status' | 'fileId' | 'error'>>;
	error?: boolean;
};

type QueryResult = {
	ok: boolean;
	data?: unknown;
	errors?: Array<{ message?: string; extensions?: Record<string, unknown> }>;
};

type RagQueryInvoker = (
	variables: { prompt: string; contextLimit?: number; systemPrompt?: string },
	options: { select: Record<string, unknown> },
) => { execute(): Promise<QueryResult> };

function ragQueryInvoker(): RagQueryInvoker | null {
	const query = (db as unknown as { query?: { ragQuery?: RagQueryInvoker } }).query;
	return typeof query?.ragQuery === 'function' ? query.ragQuery.bind(query) : null;
}

const hasDraggedFiles = (event: React.DragEvent) =>
	Array.from(event.dataTransfer.types).includes('Files');

export function ShellOverlay() {
	const [open, setOpen] = React.useState(false);
	if (!ragQueryInvoker()) return null;
	return (
		<div className='fixed bottom-4 right-4 z-50 flex justify-end'>
			{open ? (
				<DocumentChatPopover onClose={() => setOpen(false)} />
			) : (
				<Button
					type='button'
					size='icon'
					className='size-12 rounded-full shadow-lg'
					aria-label='Ask about the documents'
					onClick={() => setOpen(true)}
				>
					<MessageCircleIcon className='size-5' />
				</Button>
			)}
		</div>
	);
}

function DocumentChatPopover({ onClose }: { onClose: () => void }) {
	const { userId } = useSession();
	const [draft, setDraft] = React.useState('');
	const [attachments, setAttachments] = React.useState<ChatAttachment[]>([]);
	const [dragging, setDragging] = React.useState(false);
	const [sending, setSending] = React.useState(false);
	const [messages, setMessages] = React.useState<ChatMessage[]>([]);
	const nextId = React.useRef(0);
	const dragDepth = React.useRef(0);
	const sendingRef = React.useRef(false);
	const uploadControllers = React.useRef(new Map<string, AbortController>());
	const makeId = () => {
		nextId.current += 1;
		return `chat-${nextId.current}`;
	};

	const uploader = React.useMemo(
		() =>
			createFileField(
				{},
				{
					appEndpoint: runtimeConfig.appEndpoint,
					storageEndpoint: runtimeConfig.storageEndpoint,
					defaultOwner: () => userId,
				},
			),
		[userId],
	);

	const uploadOne = React.useCallback(
		async (attachment: ChatAttachment, file: File) => {
			const upload = uploader.upload;
			if (!upload) {
				setAttachments((current) =>
					current.map((item) =>
						item.id === attachment.id
							? { ...item, status: 'failed', error: 'Uploads are not enabled for this file store.' }
							: item,
					),
				);
				return;
			}
			const controller = new AbortController();
			uploadControllers.current.set(attachment.id, controller);
			try {
				const uploaded = await upload(file, {
					values: {},
					record: null,
					signal: controller.signal,
					onProgress: () => {},
				});
				if (!uploaded.id || !uploaded.key) {
					throw new Error('Storage did not return a file reference.');
				}
				setAttachments((current) =>
					current.map((item) =>
						item.id === attachment.id
							? { ...item, status: 'ready', fileId: uploaded.id, key: uploaded.key, error: undefined }
							: item,
					),
				);
			} catch (error) {
				if (controller.signal.aborted) return;
				setAttachments((current) =>
					current.map((item) =>
						item.id === attachment.id
							? { ...item, status: 'failed', error: describeError(error) }
							: item,
					),
				);
			} finally {
				if (uploadControllers.current.get(attachment.id) === controller) {
					uploadControllers.current.delete(attachment.id);
				}
			}
		},
		[uploader],
	);

	React.useEffect(
		() => () => {
			for (const controller of uploadControllers.current.values()) controller.abort();
			uploadControllers.current.clear();
		},
		[],
	);

	const addFiles = React.useCallback(
		(files: File[]) => {
			if (files.length === 0 || sendingRef.current) return;
			for (const file of files) {
				const attachment = createChatAttachment(file);
				setAttachments((current) => [...current, attachment]);
				void readLocalAttachmentText(file).then((localText) => {
					if (!localText) return;
					setAttachments((current) =>
						current.map((item) => (item.id === attachment.id ? { ...item, localText } : item)),
					);
				});
				void uploadOne(attachment, file);
			}
		},
		[uploadOne],
	);

	const removeAttachment = (id: string) => {
		uploadControllers.current.get(id)?.abort();
		uploadControllers.current.delete(id);
		setAttachments((current) => current.filter((item) => item.id !== id));
	};

	const ask = useMutation({
		mutationFn: async (input: {
			question: string;
			ready: ChatAttachment[];
			contexts: AttachmentContext[];
		}) => {
			const ragQuery = ragQueryInvoker();
			if (!ragQuery) throw new Error('Document Q&A (ragQuery) is not enabled for this app.');
			const built = buildRagPrompt(input.question, input.ready, input.contexts);
			const result = await ragQuery(
				{
					prompt: built.prompt,
					contextLimit: 5,
					...(built.systemPrompt ? { systemPrompt: built.systemPrompt } : {}),
				},
				{
					select: {
						answer: true,
						sources: {
							select: {
								content: true,
								similarity: true,
								tableName: true,
								parentId: true,
								artifactId: true,
							},
						},
					},
				},
			).execute();
			if (!result.ok) throw new RequestFailure(result.errors ?? []);
			const answer = (result.data as { ragQuery?: { answer?: string | null; sources?: RagSource[] | null } | null })
				.ragQuery;
			return {
				answer,
				attachmentSources: resolveAttachmentSources(built.attachmentSources, answer),
			};
		},
	});

	const send = async () => {
		const question = draft.trim();
		const submittedDraft = draft;
		const ready = readyAttachments(attachments);
		const pending = pendingAttachments(attachments);
		if (sendingRef.current || ask.isPending || pending.length > 0) return;
		if (!question && ready.length === 0) return;
		sendingRef.current = true;
		setSending(true);
		const sentAttachments = attachments.map(({ id, name, status, fileId, error }) => ({
			id,
			name,
			status,
			...(fileId ? { fileId } : {}),
			...(error ? { error } : {}),
		}));
		const sentIds = new Set(sentAttachments.map((attachment) => attachment.id));
		const userMessage: ChatMessage = {
			id: makeId(),
			role: 'user',
			text: question || `Summarize the attached file${ready.length === 1 ? '' : 's'}.`,
			at: new Date().toISOString(),
			attachments: sentAttachments,
		};
		setMessages((current) => [...current, userMessage]);
		try {
			const contextMap = await loadStorageAttachmentContexts({
				storageEndpoint: runtimeConfig.storageEndpoint,
				fileIds: ready.map((attachment) => attachment.fileId ?? '').filter(Boolean),
			});
			const contexts = ready.map((attachment) =>
				contextForAttachment(attachment, contextMap.get(attachment.fileId ?? '')),
			);
			const { answer, attachmentSources } = await ask.mutateAsync({
				question: userMessage.text,
				ready,
				contexts,
			});
			setMessages((current) => [
				...current,
				{
					id: makeId(),
					role: 'assistant',
					text: answer?.answer?.trim() || 'No answer was returned for that question.',
					at: new Date().toISOString(),
					sources: answer?.sources ?? [],
					attachmentSources,
				},
			]);
			setDraft((current) => (current === submittedDraft ? '' : current));
			setAttachments((current) => current.filter((item) => !sentIds.has(item.id)));
		} catch (error) {
			setMessages((current) => [
				...current,
				{
					id: makeId(),
					role: 'assistant',
					text: describeError(error),
					at: new Date().toISOString(),
					error: true,
				},
			]);
		} finally {
			sendingRef.current = false;
			setSending(false);
		}
	};

	const busy = sending || ask.isPending;
	const pendingCount = pendingAttachments(attachments).length;
	const readyCount = readyAttachments(attachments).length;
	const canSend = !busy && pendingCount === 0 && (draft.trim().length > 0 || readyCount > 0);

	return (
		<div
			className='flex h-[min(520px,calc(100dvh-2rem))] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl'
			onDragEnter={(event) => {
				if (!hasDraggedFiles(event) || sendingRef.current) return;
				event.preventDefault();
				dragDepth.current += 1;
				setDragging(true);
			}}
			onDragOver={(event) => {
				if (!hasDraggedFiles(event) || sendingRef.current) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = 'copy';
			}}
			onDragLeave={(event) => {
				if (!hasDraggedFiles(event)) return;
				event.preventDefault();
				dragDepth.current = Math.max(0, dragDepth.current - 1);
				if (dragDepth.current === 0) setDragging(false);
			}}
			onDrop={(event) => {
				if (!hasDraggedFiles(event)) return;
				event.preventDefault();
				dragDepth.current = 0;
				setDragging(false);
				if (!sendingRef.current) addFiles(Array.from(event.dataTransfer.files));
			}}
			data-dragging={dragging ? 'true' : undefined}
		>
			<div className='flex items-start justify-between gap-2 border-b border-border px-3 py-2.5'>
				<div className='min-w-0'>
					<p className='flex items-center gap-1.5 text-sm font-medium text-foreground'>
						<MessageCircleIcon className='size-4' />
						Ask the documents
					</p>
					<p className='text-xs text-muted-foreground'>Attach files or ask about your data.</p>
				</div>
				<Button type='button' variant='ghost' size='icon-xs' aria-label='Close document chat' onClick={onClose}>
					<XIcon className='size-4' />
				</Button>
			</div>

			<ChatContainer className='min-h-0 flex-1'>
				<ChatContainerContent className='gap-3 px-3 py-3'>
					{messages.length === 0 ? (
						<p className='rounded-lg border border-dashed border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground'>
							Ask a question about the files you attach or the records you can read. Answers cite their sources.
						</p>
					) : null}
					{messages.map((message) => (
						<Message key={message.id} from={message.role}>
							{message.role === 'assistant' ? <MessageAvatar fallback='AI' /> : null}
							<div className='flex min-w-0 flex-col gap-2'>
								{message.attachments && message.attachments.length > 0 ? (
									<div className='flex flex-wrap justify-end gap-1.5'>
										{message.attachments.map((attachment) => (
											<span
												key={attachment.id}
												title={attachment.error ?? attachmentStatusLabel(attachment.status)}
												className='inline-flex max-w-56 items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2 py-1 text-[0.7rem] text-muted-foreground'
											>
												<span className='truncate'>{attachment.name}</span>
												<span>{attachmentStatusLabel(attachment.status)}</span>
											</span>
										))}
									</div>
								) : null}
								<MessageContent
									markdown={message.role === 'assistant' && !message.error}
									className={message.error ? 'text-destructive' : undefined}
								>
									{message.text}
								</MessageContent>
								{message.attachmentSources && message.attachmentSources.some((attachment) => attachment.used) ? (
									<Sources label='Attached files used'>
										{message.attachmentSources
											.filter((attachment) => attachment.used)
											.map((attachment, index) => (
												<Source
													key={`${message.id}-attachment-${index}`}
													title={attachment.name}
													description={[
														attachment.artifactId ? `artifactId: ${attachment.artifactId}` : '',
														`fileId: ${attachment.fileId}`,
													]
														.filter(Boolean)
														.join(' · ')}
													showTitle
												/>
											))}
									</Sources>
								) : null}
								{message.attachmentSources && message.attachmentSources.some((attachment) => !attachment.used) ? (
									<Sources label='Attached files (metadata only)'>
										{message.attachmentSources
											.filter((attachment) => !attachment.used)
											.map((attachment, index) => (
												<Source
													key={`${message.id}-attachment-meta-${index}`}
													title={attachment.name}
													description={`metadata only · fileId: ${attachment.fileId}`}
													showTitle
												/>
											))}
									</Sources>
								) : null}
								{message.sources && message.sources.length > 0 ? (
									<Sources label='Sources'>
										{message.sources.map((source, index) => {
											const excerpt = source.content.replace(/\s+/g, ' ').trim();
											const description = [
												excerpt ? `“${excerpt.length > 160 ? `${excerpt.slice(0, 160)}…` : excerpt}”` : '',
												source.artifactId ? `artifactId: ${source.artifactId}` : '',
												source.tableName ? `table: ${source.tableName}` : '',
											]
												.filter(Boolean)
												.join(' · ');
											return (
												<Source
													key={`${message.id}-source-${index}`}
													title={source.tableName ? `Source (${source.tableName})` : 'Document source'}
													description={description || undefined}
													showTitle
												/>
											);
										})}
									</Sources>
								) : null}
							</div>
						</Message>
					))}
					{ask.isPending ? (
						<Message from='assistant'>
							<MessageAvatar fallback='AI' />
							<MessageContent className='text-muted-foreground'>Searching the documents…</MessageContent>
						</Message>
					) : null}
				</ChatContainerContent>
				<ScrollButton />
			</ChatContainer>

			<div className='relative border-t border-border p-2'>
				{dragging ? (
					<div className='pointer-events-none absolute inset-1 z-10 flex items-center justify-center rounded-lg border border-dashed border-primary bg-background/85 text-xs font-medium text-foreground'>
						Drop files to attach
					</div>
				) : null}
				{attachments.length > 0 ? (
					<PromptInputAttachments>
						{attachments.map((attachment) => (
							<PromptInputAttachment
								key={attachment.id}
								name={attachment.name}
								meta={
									attachment.status === 'failed'
										? attachment.error ?? 'Upload failed'
										: `${attachmentStatusLabel(attachment.status)} · ${formatBytes(attachment.size)}`
								}
								status={
									attachment.status === 'pending'
										? 'uploading'
										: attachment.status === 'failed'
											? 'error'
											: 'ready'
								}
								onRemove={() => removeAttachment(attachment.id)}
							/>
						))}
					</PromptInputAttachments>
				) : null}
				<PromptInput
					value={draft}
					onValueChange={setDraft}
					onSubmit={() => void send()}
					isLoading={false}
				>
					<PromptInputBody>
						<PromptInputTextarea
							placeholder={
								busy
									? 'Thinking about your documents…'
									: pendingCount > 0
										? 'Waiting for uploads to finish…'
										: 'Ask about your documents…'
							}
						/>
						<PromptInputActions className='justify-between'>
							<FileUpload
								files={[]}
								variant='button'
								multiple
								disabled={busy || pendingCount > 0}
								onFilesChange={(files) => addFiles(files)}
							/>
							<PromptInputAction tooltip='Send'>
								<Button
									type='button'
									size='icon-sm'
									aria-label='Send question'
									disabled={!canSend}
									onClick={() => void send()}
								>
									<ArrowUpIcon className='size-4' />
								</Button>
							</PromptInputAction>
						</PromptInputActions>
					</PromptInputBody>
				</PromptInput>
			</div>
		</div>
	);
}
