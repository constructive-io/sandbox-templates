import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type EndpointsData = {
	targets?: Record<string, { endpoint?: unknown }>;
};

export type EndpointsFile = {
	name: string;
	path: string;
	data: EndpointsData;
};

/** The endpoints file of the app: the one `CONSTRUCTIVE_ENV` names, else the only one present. */
export function readEndpointsFile(appDir = process.cwd()): EndpointsFile {
	const directory = path.join(appDir, '.constructive', 'endpoints');
	const files = existsSync(directory)
		? readdirSync(directory)
				.filter((file) => file.endsWith('.json'))
				.sort()
		: [];
	if (files.length === 0) throw new Error('No endpoints file in .constructive/endpoints. Bind the database first.');
	const names = files.map((file) => file.slice(0, -'.json'.length));
	const environment = process.env.CONSTRUCTIVE_ENV;
	if (!environment && files.length > 1) throw new Error(`Set CONSTRUCTIVE_ENV to one of: ${names.join(', ')}.`);
	const name = environment ?? names[0];
	if (!names.includes(name)) throw new Error(`No endpoints file for ${name} in .constructive/endpoints. Bind the database first.`);
	const file = path.join(directory, `${name}.json`);
	return { name, path: file, data: JSON.parse(readFileSync(file, 'utf8')) as EndpointsData };
}

/** One target's endpoint URL, or a build-time error that names the missing target. */
export function endpointTarget(file: EndpointsFile, target: string): string {
	const endpoint = file.data.targets?.[target]?.endpoint;
	if (typeof endpoint !== 'string' || endpoint.length === 0) {
		throw new Error(`The endpoints file ${file.path} has no ${target} target. Generate the endpoints file of this environment again.`);
	}
	return endpoint;
}
