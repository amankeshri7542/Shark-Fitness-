import { useQuery } from '@tanstack/react-query';
import type { DietPlanView } from '@shark/contracts';
import { api } from '../../lib/api';
import { usePtT } from '../../lib/i18n-pt';
import { Label, Metric, Panel, Seam, SeamCell } from '../../ui/primitives';

/**
 * The diet plan the member's coach set (S07, K-66), read only, where training
 * lives. Nothing shows until there is a plan: no coach plan is not an error,
 * and a failed read leaves Train as it was (the member's own targets live in
 * Habits). The member cannot change it here; the coach can.
 */
export function DietPlanCard() {
  const t = usePtT();
  const { data } = useQuery({
    queryKey: ['training', 'diet-plan'],
    queryFn: () => api<{ dietPlan?: DietPlanView | null }>('/member/training/diet-plan'),
    retry: false,
  });
  const plan = data?.dietPlan ?? null;
  if (!plan) return null;

  const macros = [
    { key: 'energy', label: t('pt.diet.energy'), value: plan.kcal, text: (value: number) => t('pt.diet.kcal', { value }) },
    { key: 'protein', label: t('pt.diet.protein'), value: plan.proteinG, text: (value: number) => t('pt.diet.grams', { value }) },
    { key: 'carbs', label: t('pt.diet.carbs'), value: plan.carbsG, text: (value: number) => t('pt.diet.grams', { value }) },
    { key: 'fat', label: t('pt.diet.fat'), value: plan.fatG, text: (value: number) => t('pt.diet.grams', { value }) },
    { key: 'water', label: t('pt.diet.water'), value: plan.waterMl, text: (value: number) => t('pt.diet.ml', { value }) },
  ].filter((row): row is typeof row & { value: number } => row.value !== null);

  return (
    <section aria-labelledby="diet-plan-title">
      <Panel className="p-3.5">
        <h2 id="diet-plan-title">
          <Label>{t('pt.diet.title')}</Label>
        </h2>
        <p className="mt-1 text-[12px] text-foam-50">{t('pt.diet.by', { name: plan.trainerName, version: plan.version })}</p>
        {macros.length > 0 ? (
          <Seam className="mt-2.5 flex-wrap">
            {macros.map((row) => (
              <SeamCell key={row.key} className="min-w-[96px]">
                <Label>{row.label}</Label>
                <div className="mt-1">
                  <Metric value={row.text(row.value)} size="sm" />
                </div>
              </SeamCell>
            ))}
          </Seam>
        ) : null}
        {plan.meals.length > 0 ? (
          <div className="mt-3">
            <Label>{t('pt.diet.meals')}</Label>
            <ul className="mt-1 flex flex-col gap-1.5">
              {plan.meals.map((meal, index) => (
                <li key={`${meal.name}-${index}`} className="text-[13px] leading-relaxed">
                  <span className="font-semibold">{meal.name}</span>
                  {meal.note ? <span className="text-foam-65"> · {meal.note}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {plan.notes ? (
          <div className="mt-3">
            <Label>{t('pt.diet.notes')}</Label>
            <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-foam-80">{plan.notes}</p>
          </div>
        ) : null}
        <p className="mt-3 text-[11px] text-foam-45">{t('pt.diet.readOnly')}</p>
      </Panel>
    </section>
  );
}
