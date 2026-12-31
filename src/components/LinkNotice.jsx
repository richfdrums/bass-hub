import React from 'react';

// Shown when a bass-hub:// link arrives while a form is open. The link is kept,
// and nothing moves until Rich chooses to leave the form with "Open now".
const LinkNotice = ({ url, editing, onOpen, onDismiss }) => {
    let host = '';
    try {
        host = new URL(url).hostname.replace(/^www\./, '');
    } catch {
        host = '';
    }

    return (
        <div className="link-notice" role="status" aria-live="polite">
            <div className="link-notice-text">
                <strong>Product link waiting</strong>
                <span>
                    {editing
                        ? `${host ? `From ${host}. ` : ''}Opening it closes the form you are editing, and anything unsaved is lost.`
                        : `${host ? `From ${host}.` : ''}`}
                </span>
            </div>
            <div className="link-notice-actions">
                <button className="btn-secondary" onClick={onDismiss}>Dismiss</button>
                <button
                    className="btn-primary"
                    onClick={onOpen}
                    aria-label={editing ? 'Open now and discard what I am editing' : 'Open now'}
                >
                    Open now
                </button>
            </div>
        </div>
    );
};

export default LinkNotice;
