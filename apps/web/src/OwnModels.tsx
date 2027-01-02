// The models of one API: what each is for, and a switch for each.
import { useState } from 'react';
import {
  markedModel,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import { AGENT_MODELS } from '../../../packages/domain/src/chat-models';
import {
  chatModelsOf,
  chatPurpose,
  isKit,
  paidModelsOf,
  readsPhotos,
  type ListedModel,
} from '../../../packages/domain/src/own-models';
import { modelsLoadedAt } from './ai-services';
import { limitEffort } from './chat-models';
import { isOff, OFF } from './model-pick';

import { fill, type T } from './ui';

/** More than fit on a screen are easier to find by typing. */
const SEARCH_FROM = 12;

export function OwnModels({
  service,
  account,
  locale,
  onError,
  t,
}: {
  service: AiService;
  account: string;
  locale: string;
  onError: (error: unknown) => void;
  t: T;
}) {
  const [search, setSearch] = useState('');
  /** Shown at once, until it is saved. */
  const [changing, setChanging] = useState<Record<string, boolean>>({});
  const listed = service.listed ?? [];
  const chat = chatModelsOf(service);
  const paid = new Set(paidModelsOf(service));
  const usable = new Set([...chat, ...paid]);
  const marked = (id: string) => markedModel(service.id, id);
  const all: ListedModel[] = [
    ...listed,
    ...chat
      .filter((id) => !listed.some((one) => one.id === id))
      .map((id) => ({ id, use: 'chat' as const })),
  ];
  if (!all.length) return null;
  const isOn = (id: string) => changing[id] ?? !isOff(account, marked(id));
  const purpose = ({ id, use, about }: ListedModel) =>
    [
      about ??
        t(use === 'chat' ? `modelFor_${chatPurpose(id)}` : `modelUse_${use}`),
      usable.has(id) && readsPhotos(service, id) && t('modelReadsPhotos'),
      paid.has(id) && t('modelExternalOnly'),
      !usable.has(id) &&
        t(
          isKit(service) && use === 'chat'
            ? 'modelPriceUnknown'
            : 'modelNotForChats',
        ),
    ]
      .filter(Boolean)
      .join(' · ');
  const shown = all.filter((model) =>
    `${model.id} ${purpose(model)}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const on = [...usable].filter(isOn).length;
  const loaded = modelsLoadedAt(account, service);
  const change = (id: string, to: boolean) => {
    setChanging((now) => ({ ...now, [id]: to }));
    limitEffort(account, marked(id), to ? '' : OFF)
      .catch(onError)
      .finally(() =>
        setChanging((now) =>
          Object.fromEntries(Object.entries(now).filter(([one]) => one !== id)),
        ),
      );
  };
  return (
    <fieldset className="own-models">
      <legend>{fill(t('ownModelsOn'), { on, all: usable.size })}</legend>
      <p className="subtle">
        {t('ownModelsHint')}
        {loaded !== null &&
          ` ${fill(t('ownModelsLoaded'), {
            date: new Date(loaded).toLocaleString(locale, {
              ...{ dateStyle: 'medium', timeStyle: 'short' },
            }),
          })}`}
      </p>
      {on > AGENT_MODELS && (
        <p className="subtle">
          {fill(t('ownModelsMany'), { count: AGENT_MODELS })}
        </p>
      )}
      {all.length >= SEARCH_FROM && (
        <input
          type="search"
          value={search}
          aria-label={t('ownModelsSearch')}
          placeholder={t('ownModelsSearch')}
          onChange={(event) => setSearch(event.target.value)}
          // It is part of the form, which Enter would send.
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
      )}
      <ul>
        {shown.map((model) => (
          <li key={model.id}>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={usable.has(model.id) && isOn(model.id)}
                disabled={!usable.has(model.id) || model.id in changing}
                onChange={(event) => change(model.id, event.target.checked)}
              />
              <span>
                {model.id}
                <small>{purpose(model)}</small>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
