import React, { useCallback, useEffect, useState } from 'react';
import type { KbTopicSummary } from '../../shared/kb';
import ImportDialog from './ImportDialog';
import TopicArticle from './TopicArticle';
import TopicList from './TopicList';
import { importApi } from './format';

interface Props {
    onOpenSettings: () => void;
}

/** The Knowledge Base tab: the topic list, or one topic's article. */
const KnowledgeBase = ({ onOpenSettings }: Props) => {
    const [topics, setTopics] = useState<KbTopicSummary[] | null>(null);
    const [openId, setOpenId] = useState<number | null>(null);
    const [importing, setImporting] = useState(false);
    const canImport = importApi() !== null;

    const load = useCallback(async () => {
        try {
            setTopics(await window.fishingApi.kbListTopics());
        } catch (err) {
            console.error('Failed to load topics:', err);
            setTopics([]);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const open = (id: number) => {
        setImporting(false);
        setOpenId(id);
    };

    return (
        <>
            {openId !== null ? (
                <TopicArticle
                    key={openId}
                    topicId={openId}
                    onBack={() => {
                        setOpenId(null);
                        load();
                    }}
                    onOpenSettings={onOpenSettings}
                />
            ) : (
                topics && <TopicList topics={topics} canImport={canImport} onOpen={open} onImport={() => setImporting(true)} />
            )}
            {importing && (
                <ImportDialog
                    onClose={() => setImporting(false)}
                    onOpenTopic={open}
                    onOpenSettings={() => {
                        setImporting(false);
                        onOpenSettings();
                    }}
                    onChanged={load}
                />
            )}
        </>
    );
};

export default KnowledgeBase;
