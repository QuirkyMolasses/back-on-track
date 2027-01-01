import {
  modelPriceSchema,
  type ModelPrice,
} from '../../../packages/domain/src/measure';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const PATH = '/api/assistant/prices';
/** What the user says each model costs, on all devices. */
export const priceList = vaultList<ModelPrice>(
  PATH,
  'prices',
  modelPriceSchema,
  () => null,
);
export const deletePrice = (vault: PrivateVaultController, id: string) =>
  vault.api(PATH, 'DELETE', { id });
