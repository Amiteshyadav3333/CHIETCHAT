import { useId } from 'react';
import { ChevronDownIcon } from '@heroicons/react/24/outline';

export default function ContactSettingRow({ title, icon: Icon, open, onClick, children }) {
    const panelId = useId();
    const expandable = children !== undefined;
    return <div className="contact-setting">
        <button type="button" className="contact-setting-row" onClick={onClick}
            aria-expanded={expandable ? open : undefined} aria-controls={expandable ? panelId : undefined}>
            {Icon && <Icon aria-hidden="true" className="h-5 w-5 shrink-0" />}
            <span>{title}</span>
            {expandable && <ChevronDownIcon aria-hidden="true" className="contact-setting-chevron" />}
        </button>
        {expandable && <div id={panelId} className="contact-setting-panel" hidden={!open}>{open && children}</div>}
    </div>;
}
