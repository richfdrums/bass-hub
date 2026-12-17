import React, { useState } from 'react';
import type { AiModelInfo } from '../shared/ai';

interface ModelPickerProps {
    id: string;
    /** The chosen model ID, or ''. */
    value: string;
    models: AiModelInfo[];
    disabled: boolean;
    onPick: (model: string) => void;
}

export const priceLabel = ({ inputPrice, outputPrice }: AiModelInfo) =>
    inputPrice === null || outputPrice === null
        ? ''
        : `$${inputPrice.toFixed(2)} in / $${outputPrice.toFixed(2)} out per million tokens`;

/**
 * Searchable model list. Nothing changes until an option is picked: leaving the
 * box cancels, and an ID that isn't listed has to be picked as such.
 */
const ModelPicker = ({ id, value, models, disabled, onPick }: ModelPickerProps) => {
    // Null while closed.
    const [search, setSearch] = useState<string | null>(null);
    const [active, setActive] = useState(0);

    const typed = (search ?? '').trim();
    const words = typed.toLowerCase().split(/\s+/);
    const options = models
        .filter((m) => words.every((word) => `${m.name} ${m.id}`.toLowerCase().includes(word)))
        .map((m) => ({ id: m.id, title: m.name, detail: [m.id, priceLabel(m)].filter(Boolean).join(' · ') }));
    if (typed && !models.some((m) => m.id === typed)) {
        options.push({ id: typed, title: `Use "${typed}"`, detail: "A model ID that isn't in this list" });
    }

    const open = (text: string) => {
        setSearch(text);
        setActive(0);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive(Math.min(Math.max(active + step, 0), Math.max(options.length - 1, 0)));
        } else if (e.key === 'Enter' && options[active]) {
            onPick(options[active].id);
            e.currentTarget.blur();
        } else if (e.key === 'Escape') {
            e.currentTarget.blur();
        }
    };

    const isOpen = search !== null && options.length > 0;

    return (
        <div className="model-picker">
            <input
                id={id}
                className="settings-input"
                role="combobox"
                aria-expanded={isOpen}
                aria-controls={`${id}-options`}
                aria-activedescendant={isOpen ? `${id}-option-${active}` : undefined}
                autoComplete="off"
                spellCheck={false}
                disabled={disabled}
                value={search ?? value}
                placeholder={value || 'Search, or type a model ID'}
                onFocus={() => open('')}
                onBlur={() => setSearch(null)}
                onChange={(e) => open(e.target.value)}
                onKeyDown={onKeyDown}
            />
            {isOpen && (
                <ul id={`${id}-options`} role="listbox" className="model-options">
                    {options.map((option, i) => (
                        <li
                            key={option.id}
                            id={`${id}-option-${i}`}
                            role="option"
                            aria-selected={i === active}
                            ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                            // Keeps focus in the box, so the list is still there for the click.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                                onPick(option.id);
                                document.getElementById(id)?.blur();
                            }}
                        >
                            <span>{option.title}</span>
                            <small>{option.detail}</small>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};

export default ModelPicker;
