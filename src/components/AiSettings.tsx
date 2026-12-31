import React, { useEffect, useState } from 'react';
import ModelPicker, { priceLabel } from './ModelPicker';
import { IS_IOS } from '../shared/platform';
import { useEditingGuard } from '../shared/editing';
import {
    AI_PROVIDERS,
    AI_TASKS,
    parseModelChoice,
    type AiApi,
    type AiKeyStatus,
    type AiModelChoice,
    type AiModelList,
    type AiProvider,
    type AiResult,
    type AiTask,
} from '../shared/ai';

const PROVIDERS = Object.keys(AI_PROVIDERS) as AiProvider[];
// The iPad only asks; importing and writing happen on the Mac.
const TASKS: AiTask[] = IS_IOS ? ['ask'] : (Object.keys(AI_TASKS) as AiTask[]);
const DEVICE = IS_IOS ? 'iPad' : 'Mac';

const ai = () => window.fishingApi as typeof window.fishingApi & AiApi;

const Status = ({ result }: { result: AiResult | null }) =>
    result && (
        <p role="status" className={`ai-status ${result.ok ? 'ok' : 'failed'}`}>
            {result.message}
        </p>
    );

interface KeyRowProps {
    provider: AiProvider;
    /** The saved key's last characters, or null. */
    hint: string | null;
    onChanged: () => Promise<void>;
}

const KeyRow = ({ provider, hint, onChanged }: KeyRowProps) => {
    const { label, keyPlaceholder } = AI_PROVIDERS[provider];
    const [draft, setDraft] = useState('');
    useEditingGuard(draft !== '');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<AiResult | null>(null);

    const run = async (action: () => Promise<AiResult>) => {
        setBusy(true);
        setResult(null);
        setResult(await action());
        setBusy(false);
    };

    // Saving also tests the key, so a bad paste shows up right away.
    const save = () =>
        run(async () => {
            const saved = await ai().saveAiKey(provider, draft);
            if (!saved.ok) return saved;
            setDraft('');
            await onChanged();
            return ai().testAiKey(provider);
        });

    const remove = () => {
        if (!window.confirm(`Remove the saved ${label} key from this ${DEVICE}?`)) return;
        run(async () => {
            const removed = await ai().deleteAiKey(provider);
            await onChanged();
            return removed;
        });
    };

    return (
        <div className="ai-row">
            <label htmlFor={`ai-key-${provider}`}>{label} API key</label>
            <div className="ai-controls">
                <input
                    id={`ai-key-${provider}`}
                    type="password"
                    autoComplete="off"
                    className="settings-input"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={hint ? `Saved, ends in ${hint}` : keyPlaceholder}
                />
                <button className="btn-primary" onClick={save} disabled={busy || !draft.trim()}>
                    Save
                </button>
                {hint && (
                    <>
                        <button className="btn-secondary" onClick={() => run(() => ai().testAiKey(provider))} disabled={busy}>
                            Test
                        </button>
                        <button className="btn-secondary" onClick={remove} disabled={busy}>
                            Remove
                        </button>
                    </>
                )}
            </div>
            {busy ? <p role="status">Checking...</p> : <Status result={result} />}
        </div>
    );
};

interface ModelRowProps {
    task: AiTask;
    choice: AiModelChoice;
    hasKey: boolean;
    /** Undefined while loading, or when there is no key to load it with. */
    list: AiModelList | undefined;
    onChange: (choice: AiModelChoice) => Promise<void>;
}

const ModelRow = ({ task, choice, hasKey, list, onChange }: ModelRowProps) => {
    const { label, description, structured } = AI_TASKS[task];
    const providerLabel = AI_PROVIDERS[choice.provider].label;
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<AiResult | null>(null);

    const models = list?.ok ? list.models.filter((m) => !structured || m.structured !== false) : [];
    const current = list?.ok ? list.models.find((m) => m.id === choice.model) : undefined;

    const change = async (next: AiModelChoice) => {
        setResult(null);
        await onChange(next);
    };

    const test = async () => {
        setBusy(true);
        setResult(null);
        setResult(await ai().testAiModel(task));
        setBusy(false);
    };

    let note = '';
    if (!hasKey) note = `Add an ${providerLabel} API key above to use this.`;
    else if (!list) note = 'Loading models...';
    else if (!list.ok) note = `Couldn't load the model list. ${list.message}`;
    else if (!choice.model) note = 'No model chosen yet.';
    else if (!current) note = `Not in ${providerLabel}'s list. Use Test to check that it works.`;
    else if (structured && current.structured === false) note = "This model can't return structured data, which this job needs.";
    else note = [current.name, priceLabel(current)].filter(Boolean).join(', ');

    return (
        <div className="ai-row">
            <label htmlFor={`ai-model-${task}`}>{label}</label>
            <p>{description}</p>
            <div className="ai-controls">
                <select
                    aria-label={`${label} provider`}
                    value={choice.provider}
                    disabled={busy}
                    onChange={(e) => change({ provider: e.target.value as AiProvider, model: '' })}
                >
                    {PROVIDERS.map((p) => (
                        <option key={p} value={p}>{AI_PROVIDERS[p].label}</option>
                    ))}
                </select>
                <ModelPicker
                    id={`ai-model-${task}`}
                    value={choice.model}
                    models={models}
                    disabled={busy}
                    onPick={(model) => change({ ...choice, model })}
                />
                <button className="btn-secondary" onClick={test} disabled={busy || !hasKey || !choice.model}>
                    Test
                </button>
            </div>
            <p>{note}</p>
            {busy ? <p role="status">Asking the model...</p> : <Status result={result} />}
        </div>
    );
};

const AiSettings = () => {
    const [keys, setKeys] = useState<AiKeyStatus | null>(null);
    const [choices, setChoices] = useState<Record<AiTask, AiModelChoice> | null>(null);
    const [lists, setLists] = useState<Partial<Record<AiProvider, AiModelList>>>({});

    const loadList = async (provider: AiProvider) => {
        const list = await ai().listAiModels(provider);
        setLists((prev) => ({ ...prev, [provider]: list }));
    };

    /** Re-reads which keys are saved and loads the models each one can use. */
    const loadKeys = async () => {
        const status = await ai().getAiKeyStatus();
        setKeys(status);
        setLists({});
        PROVIDERS.filter((p) => status[p]).forEach(loadList);
    };

    useEffect(() => {
        const loadChoices = async () => {
            const entries = await Promise.all(
                TASKS.map(async (task) => [task, parseModelChoice(await ai().getSetting(AI_TASKS[task].setting))])
            );
            setChoices(Object.fromEntries(entries));
        };
        loadKeys();
        loadChoices();
    }, []);

    const saveChoice = async (task: AiTask, choice: AiModelChoice) => {
        setChoices((prev) => prev && { ...prev, [task]: choice });
        await ai().updateSetting(AI_TASKS[task].setting, JSON.stringify(choice));
    };

    return (
        <section className="settings-section">
            <div className="section-header">
                <div className="section-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
                        <path d="M19 16v5M16.5 18.5h5" />
                    </svg>
                </div>
                <div className="section-info">
                    <h2>AI</h2>
                    <p>
                        {IS_IOS
                            ? 'The provider and model Ask AI uses. A snapshot from the Mac brings its model choice with it.'
                            : 'Providers and models for the Knowledge Base. Changes apply right away.'}
                    </p>
                </div>
            </div>

            {keys && choices && (
                <div className="settings-actions">
                    <div className="action-card full-width">
                        <h3>API Keys</h3>
                        <p>Use one or both. Keys are kept in this {DEVICE}'s Keychain and never included in backups or snapshots.</p>
                        {PROVIDERS.map((p) => (
                            <KeyRow key={p} provider={p} hint={keys[p]} onChanged={loadKeys} />
                        ))}
                    </div>

                    <div className="action-card full-width">
                        <h3>Models</h3>
                        <p>
                            {IS_IOS ? '' : 'Each job has its own provider and model. '}
                            Test sends one tiny request, which costs a fraction of a cent.
                        </p>
                        {TASKS.map((task) => (
                            <ModelRow
                                key={task}
                                task={task}
                                choice={choices[task]}
                                hasKey={Boolean(keys[choices[task].provider])}
                                list={lists[choices[task].provider]}
                                onChange={(choice) => saveChoice(task, choice)}
                            />
                        ))}
                    </div>
                </div>
            )}
        </section>
    );
};

export default AiSettings;
