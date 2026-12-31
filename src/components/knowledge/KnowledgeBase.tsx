import { useDataRefresh } from '../../shared/refresh';
import React, { useCallback, useEffect, useState } from 'react';
import type { KbQueueState, KbTopicSummary } from '../../shared/kb';
import ImportDialog from './ImportDialog';
import InboxDialog from './InboxDialog';
import { useDetailFocus } from '../ask/focus';
import QueuePanel from './QueuePanel';
import ReviewScreen from './ReviewScreen';
import TopicArticle from './TopicArticle';
import TopicList from './TopicList';
import { importApi } from './format';

interface Props {
    onOpenSettings: () => void;
}

/** The Knowledge Base tab: the topic list, one topic's article, or the review of imported videos. */
const KnowledgeBase = ({ onOpenSettings }: Props) => {
    const [topics, setTopics] = useState<KbTopicSummary[] | null>(null);
    const [openId, setOpenId] = useState<number | null>(null);
    const [reviewing, setReviewing] = useState(false);
    const [importing, setImporting] = useState(false);
    const [inboxOpen, setInboxOpen] = useState(false);
    const [queue, setQueue] = useState<KbQueueState | null>(null);
    const api = importApi();
    const openTopic = topics?.find((t) => t.id === openId);
    // Ask AI, opened while a topic is shown, starts from that topic.
    useDetailFocus(openTopic ? { kind: 'topic', id: openTopic.id, label: openTopic.name } : null);

    const load = useCallback(async () => {
        try {
            setTopics(await window.fishingApi.kbListTopics());
        } catch (err) {
            console.error('Failed to load topics:', err);
            setTopics([]);
        }
    }, []);

    const loadQueue = useCallback(async () => {
        if (api) setQueue(await api.kbQueue());
    }, [api]);

    useEffect(() => {
        load();
    }, [load]);

    useDataRefresh(load); // after a sync

    // The queue reports every step; reload both, since a finished item adds
    // a video to review or rewrites an article.
    useEffect(() => {
        if (!api) return;
        loadQueue();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = api.kbOnQueueChange(() => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                loadQueue();
                load();
            }, 250);
        });
        return () => {
            clearTimeout(timer);
            stop();
        };
    }, [api, load, loadQueue]);

    const open = (id: number) => {
        setImporting(false);
        setReviewing(false);
        setOpenId(id);
    };

    const reloadAll = () => {
        load();
        loadQueue();
    };

    let view: React.ReactNode;
    if (openId !== null) {
        view = (
            <TopicArticle
                key={openId}
                topicId={openId}
                onBack={() => {
                    setOpenId(null);
                    reloadAll();
                }}
                onOpenSettings={onOpenSettings}
            />
        );
    } else if (reviewing) {
        view = <ReviewScreen onBack={() => setReviewing(false)} onFiled={reloadAll} />;
    } else if (topics) {
        view = (
            <TopicList
                topics={topics}
                canImport={api !== null}
                onOpen={open}
                onImport={() => setImporting(true)}
                queuePanel={
                    queue && <QueuePanel queue={queue} onReview={() => setReviewing(true)} onInbox={() => setInboxOpen(true)} onOpenSettings={onOpenSettings} />
                }
            />
        );
    }

    return (
        <>
            {view}
            {inboxOpen && (
                <InboxDialog
                    onClose={() => {
                        setInboxOpen(false);
                        reloadAll();
                    }}
                />
            )}
            {importing && (
                <ImportDialog
                    onClose={() => {
                        setImporting(false);
                        reloadAll();
                    }}
                    onOpenTopic={open}
                    onOpenSettings={() => {
                        setImporting(false);
                        onOpenSettings();
                    }}
                    onChanged={reloadAll}
                />
            )}
        </>
    );
};

export default KnowledgeBase;
