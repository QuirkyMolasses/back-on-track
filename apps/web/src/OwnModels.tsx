// The models of the user's own API: what each is for, and a switch for each.
import { useState } from 'react';
import {
  ownModel,
  type OwnService,
} from '../../../packages/domain/src/ai-connection';
import { AGENT_MODELS } from '../../../packages/domain/src/chat-models';
import {
  chatModelsOf,
  chatPurpose,
  ownSeesPhotos,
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
  service: OwnService;
  account: string;
  locale: string;
  onError: (error: unknown) => void;
  t: T;
}) {
  const [search, setSearch] = useState('');
  /** Shown at once, until it is saved. */
  const [changing, setChanging] = useState<Record<string, boolean>>({});
  const listed = service.listed ?? [];
  const usable = new Set(chatModelsOf(service));
  const all: ListedModel[] = [
    ...listed,
    ...service.models
      .filter((id) => !listed.some((one) => one.id === id))
      .map((id) => ({ id, use: 'chat' as const })),
  ];
  if (!all.length) return null;
  const isOn = (id: string) => changing[id] ?? !isOff(account, ownModel(id));
  const purpose = ({ id, use, about }: ListedModel) =>
    [
      about ??
        t(use === 'chat' ? `modelFor_${chatPurpose(id)}` : `modelUse_${use}`),
      usable.has(id) && ownSeesPhotos(service, id) && t('modelReadsPhotos'),
      !usable.has(id) && t('modelNotForChats'),
    ]
      .filter(Boolean)
      .join(' · ');
  const shown = all.filter((model) =>
    `${model.id} ${purpose(model)}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const on = [...usable].filter(isOn).length;
  const loaded = modelsLoadedAt(account, service.url);
  const change = (id: string, to: boolean) => {
    setChanging((now) => ({ ...now, [id]: to }));
    limitEffort(account, ownModel(id), to ? '' : OFF)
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
