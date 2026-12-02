import { SelectField } from '@/components/ui';
import type { Schemas } from '@/lib/api';

export const conditionLabel = {
  BUENA: 'Buena',
  MALA: 'Mala',
} satisfies Record<Schemas['ToolCondition'], string>;

export const conditionOptions = [
  { value: 'BUENA', label: conditionLabel.BUENA },
  { value: 'MALA', label: conditionLabel.MALA },
];

export function ConditionField(props: {
  value: Schemas['ToolCondition'];
  onChange: (condition: Schemas['ToolCondition']) => void;
}) {
  return <SelectField label="Condición" options={conditionOptions} value={props.value}
    onChange={(event) => props.onChange(event.target.value as Schemas['ToolCondition'])} />;
}

