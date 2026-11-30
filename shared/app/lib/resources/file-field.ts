import type { FileFieldStorage } from '@/components/ui/resource-kit';
import { scopeFeatures } from '@/config/scopes';

import { currentUserId } from '../auth/token-manager.ts';
import { runtimeConfig } from '../runtime/config';
import { createFileField, type FileBinding } from './file-storage.ts';
import { activeScope } from './scope.ts';

/** An upload with no owner from its record goes to the workspace the switcher picks, else to the user's own organization. */
export function fileField(binding: FileBinding): FileFieldStorage {
	return createFileField(binding, {
		appEndpoint: runtimeConfig.appEndpoint,
		storageEndpoint: runtimeConfig.storageEndpoint,
		defaultOwner: () => (scopeFeatures.workspace ? activeScope.id(scopeFeatures.workspace) : currentUserId()),
	});
}
