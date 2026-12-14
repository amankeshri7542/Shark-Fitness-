import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { leadMoveNeedsReason, leadMoveTargets } from '@shark/domain';
import type { LeadStage } from '@shark/contracts';
import { useT } from '../../lib/i18n';
import { Button, TextAreaField } from '../../ui/console';
import { Modal } from '../../ui/overlay';
import { stageName } from './words';

/* ============================================================================
   "Move to…" on a lead card (S06). A menu button, so a lead moves without a
   drag and without opening it:

   - Enter, Space or Arrow Down opens the menu on its first stage, Arrow Up on
     its last; arrows, Home and End move; Enter or Space picks; Escape or Tab
     closes; focus goes back to the button whenever the menu closes.
   - It offers only the moves the server accepts (`leadMoveTargets`, the same
     table the API checks). `won` is never offered: a lead is won by
     converting it or linking it to a member.
   - Lost and disqualified ask for a reason first, because the server needs one.
   ========================================================================= */

export function LeadMoveMenu({
  leadId,
  name,
  stage,
  disabled = false,
  onMove,
}: {
  leadId: string;
  name: string;
  stage: string;
  disabled?: boolean;
  onMove: (to: LeadStage, reason?: string) => void;
}) {
  const t = useT();
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [asking, setAsking] = useState<LeadStage | null>(null);
  const [reason, setReason] = useState('');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const targets = leadMoveTargets(stage);

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus();
  }, [open, active]);

  const close = (returnFocus = true): void => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };

  const openAt = (index: number): void => {
    if (targets.length === 0) return;
    setActive((index + targets.length) % targets.length);
    setOpen(true);
  };

  const pick = (to: LeadStage): void => {
    close();
    if (leadMoveNeedsReason(to)) {
      setReason('');
      setAsking(to);
      return;
    }
    onMove(to);
  };

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      openAt(0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openAt(targets.length - 1);
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % targets.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i - 1 + targets.length) % targets.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(targets.length - 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  const reasonOk = reason.trim().length >= 3;

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('crm.move.buttonLabel', { name })}
        disabled={disabled || targets.length === 0}
        title={targets.length === 0 ? t('crm.move.none') : undefined}
        onClick={() => (open ? close() : openAt(0))}
        onKeyDown={onButtonKey}
        data-lead={leadId}
        className="min-h-8 border border-line-strong px-2 font-utility text-[10px] font-semibold uppercase tracking-[0.12em] text-foam-65 hover:border-sonar hover:text-sonar disabled:cursor-not-allowed disabled:opacity-40"
      >
        {t('crm.move.button')}
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={t('crm.move.menuLabel', { name })}
          onKeyDown={onMenuKey}
          onBlur={(e) => {
            // Closing on a click elsewhere; focus moving inside the menu keeps it open.
            if (!e.currentTarget.contains(e.relatedTarget as Node | null) && e.relatedTarget !== buttonRef.current) setOpen(false);
          }}
          className="absolute left-0 top-full z-20 mt-1 flex min-w-[180px] flex-col border border-line-strong bg-hull py-1 shadow-lg"
        >
          {targets.map((to, index) => (
            <button
              key={to}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={index === active ? 0 : -1}
              // Enter and Space activate a button natively, so both pick.
              onClick={() => pick(to)}
              className="px-3 py-1.5 text-left text-[12px] text-foam-80 hover:bg-wash-sonar-soft focus:bg-wash-sonar focus:text-sonar focus:outline-none"
            >
              {stageName(t, to)}
            </button>
          ))}
        </div>
      ) : null}

      {asking ? (
        <Modal
          open
          onClose={() => setAsking(null)}
          title={t('crm.move.reasonTitle', { name, stage: stageName(t, asking) })}
          width="w-[min(440px,100%)]"
          footer={
            <>
              <Button variant="ghost" onClick={() => setAsking(null)}>
                {t('crm.move.cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={!reasonOk}
                onClick={() => {
                  onMove(asking, reason.trim());
                  setAsking(null);
                }}
              >
                {t('crm.move.confirm')}
              </Button>
            </>
          }
        >
          <div className="p-4">
            <TextAreaField
              label={t('crm.move.reasonLabel')}
              hint={reasonOk ? t('crm.move.reasonHint') : t('crm.move.reasonShort')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
