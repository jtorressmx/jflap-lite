import type { DragEvent, KeyboardEvent, Ref } from 'react';
import { useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';

import { FiniteTransitionInput } from '@/components/graph/FiniteTransitionInput';
import {
   FiArrowLeft,
   FiArrowRight,
   FiCheck,
   FiCircle,
   FiCopy,
   FiCornerUpRight,
   FiList,
   FiMinus,
   FiPlus,
   FiTrash2,
   FiX,
   LuGripVertical,
   LuRoute,
} from '@/components/icons';
import { Button } from '@/components/ui/Button';
import { CharacterInput } from '@/components/ui/CharacterInput';
import { IconButton } from '@/components/ui/IconButton';
import { PopoverHeading } from '@/components/ui/PopoverHeading';
import { UnsavedChangesDialog } from '@/components/ui/UnsavedChangesDialog';
import { transitionLabels } from '@/domain/finite/transitionInput';
import type { TransitionRuleOperation } from '@/domain/graphEditing';
import type { Machine, Preferences } from '@/domain/model';
import { machineKind } from '@/domain/model';
import { normalizeRead, normalizeWrite, validateTransition } from '@/domain/turing';
type Transition = Machine['transitions'][number];
export type TransitionEditorHandle = { requestClose: () => void; hasUnsavedChanges: boolean };
type TransitionDraft = {
   key: string;
   id?: string;
   read: string;
   write: string;
   move: Transition['move'];
};
type TransitionError = { message: string; ruleKey?: string };
/** Creates a stable draft for an existing or new rule.
 * @param transition - Optional existing rule.
 * @returns An editable rule with its original identifier retained.
 */
function createDraft(transition?: Transition): TransitionDraft {
   return {
      key: transition?.id ?? crypto.randomUUID(),
      id: transition?.id,
      read: transition?.read ?? '',
      write: transition?.write ?? '',
      move: transition?.move ?? 'R',
   };
}

/** Shows direct controls for choosing a transition movement.
 * @param props - Movement control options.
 * @param props.label - Accessible name for the movement group.
 * @param props.value - Currently selected movement.
 * @param props.allowStay - Whether stationary movement is enabled.
 * @param props.onChange - Receives the movement selected by the user.
 * @returns The movement controls.
 */
function MovementControl({
   label,
   value,
   allowStay,
   onChange,
}: {
   label: string;
   value: Transition['move'];
   allowStay: boolean;
   onChange: (value: Transition['move']) => void;
}) {
   return (
      <div className="transition-movement-control" role="group" aria-label={label}>
         <IconButton
            label="Mover a la izquierda"
            active={value === 'L'}
            onClick={() => onChange('L')}
         >
            <FiArrowLeft />
         </IconButton>
         <IconButton
            label="Mover a la derecha"
            active={value === 'R'}
            onClick={() => onChange('R')}
         >
            <FiArrowRight />
         </IconButton>
         {(allowStay || value === 'S') && (
            <IconButton label="Permanecer" active={value === 'S'} onClick={() => onChange('S')}>
               <FiCircle />
            </IconButton>
         )}
      </div>
   );
}
/**
 * Edits transition rules.
 * @param props - Component options.
 * @param [props.ref] - Exposes draft-aware dismissal.
 * @param props.machine - Machine used by the component.
 * @param props.preferences - Preferences used by this component.
 * @param [props.transition] - Existing transition; omit it to create a new transition.
 * @param [props.from] - Source state identifier, required when creating a transition.
 * @param [props.to] - Destination state identifier, required when creating a transition.
 * @param [props.destination] - Destination state and operation to apply when saving the draft.
 * @param props.onSave - Receives edited rules and an optional repeat flag, returning an error when the save is rejected.
 * @param [props.onDelete] - Requests deleting the item; receives no arguments.
 * @param [props.onStraighten] - Requests removing transition curvature when provided; receives no arguments.
 * @param [props.onPickDestination] - Starts destination selection for the given rules and operation.
 * @param props.onClose - Requests closing the component; receives no arguments.
 * @returns The transition rule form.
 */
export function TransitionProperties({
   ref,
   machine,
   preferences,
   transition,
   from,
   to,
   destination: pickedDestination,
   onSave,
   onDelete,
   onStraighten,
   onPickDestination,
   onClose,
}: {
   ref?: Ref<TransitionEditorHandle>;
   machine: Machine;
   preferences: Preferences;
   transition?: Transition;
   from?: string;
   to?: string;
   destination?: { stateId: string; operation: TransitionRuleOperation };
   onSave: (t: Transition[], repeat?: boolean) => string | void;
   onDelete?: () => void;
   onStraighten?: () => void;
   onPickDestination?: (ruleIds: readonly string[], operation: TransitionRuleOperation) => void;
   onClose: () => void;
}) {
   const finite = machineKind(machine) === 'fa';
   const a = transition?.from ?? from!,
      b = transition?.to ?? to!;
   const destination = pickedDestination?.operation === 'move' ? pickedDestination.stateId : b;
   const [initialRules] = useState<TransitionDraft[]>(() => {
      if (finite) return [createDraft(transition)];
      const existing = machine.transitions
         .filter((item) => item.from === a && item.to === b)
         .map(createDraft);
      return transition ? existing : [...existing, createDraft()];
   });
   const [rules, setRules] = useState(initialRules);
   const [compactKey, setCompactKey] = useState(
      transition?.id ?? initialRules[initialRules.length - 1].key
   );
   const [finiteRead, setFiniteRead] = useState(transition?.read ?? '');
   const [multipleRules, setMultipleRules] = useState(false);
   const [selection, setSelection] = useState<{
      operation: TransitionRuleOperation;
      ruleIds: ReadonlySet<string>;
   } | null>(null);
   const [error, setError] = useState<TransitionError | null>(null);
   const errorId = useId();
   const invalidRow = useRef<HTMLDivElement>(null);
   const [confirmClose, setConfirmClose] = useState(false);
   const draggedRule = useRef<string | null>(null);
   const [draggingRule, setDraggingRule] = useState<string | null>(null);
   const [dropTargetRule, setDropTargetRule] = useState<string | null>(null);
   const compactIndex = Math.max(
      0,
      rules.findIndex((rule) => rule.key === compactKey)
   );
   const compactRule = rules[compactIndex];
   const read = finite ? finiteRead : compactRule.read;
   const { write, move } = compactRule;
   const existingIds = new Set(initialRules.flatMap((rule) => (rule.id ? [rule.id] : [])));
   const rulesChanged = finite
      ? finiteRead !== (transition?.read ?? '')
      : JSON.stringify(rules) !== JSON.stringify(initialRules);
   const dirty = Boolean(pickedDestination) || rulesChanged;
   const allRulesSelected = selection?.ruleIds.size === rules.length;
   /** Requests dismissal without losing an edited draft.
    * @returns No value.
    */
   function requestClose() {
      if (selection) setSelection(null);
      else if (dirty) setConfirmClose(true);
      else onClose();
   }
   useImperativeHandle(ref, () => ({ requestClose, hasUnsavedChanges: dirty }));
   useLayoutEffect(() => {
      if (error?.ruleKey && multipleRules) {
         invalidRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
   }, [error, multipleRules]);
   const hasCurvature = machine.transitions.some(
      (item) => item.from === a && item.to === b && item.control
   );
   const saveLabel = `${rules.length > 1 ? `Guardar ${rules.length} transiciones` : 'Guardar transición'}${!finite && dirty ? ' (cambios sin guardar)' : ''}`;
   const saveClassName = `transition-save${dirty ? ' has-changes' : ''}`;
   /** Moves a rule to another rule's position while retaining draft identifiers.
    * @param sourceKey - Stable key of the rule to move.
    * @param targetKey - Stable key of the destination rule.
    * @returns No value.
    */
   function reorderRule(sourceKey: string, targetKey: string): void {
      setRules((current) => {
         const sourceIndex = current.findIndex((rule) => rule.key === sourceKey);
         const targetIndex = current.findIndex((rule) => rule.key === targetKey);
         if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return current;
         const next = [...current];
         const [moved] = next.splice(sourceIndex, 1);
         next.splice(targetIndex, 0, moved);
         return next;
      });
      setError(null);
   }
   /** Starts dragging a rule from its reorder handle.
    * @param event - Drag event from the handle.
    * @param ruleKey - Stable key of the dragged rule.
    * @returns No value.
    */
   function startRuleDrag(event: DragEvent<HTMLButtonElement>, ruleKey: string): void {
      draggedRule.current = ruleKey;
      setDraggingRule(ruleKey);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', ruleKey);
   }
   /** Marks a rule as a destination for an active reorder.
    * @param event - Drag event over the destination row.
    * @param ruleKey - Stable key of the destination rule.
    * @returns No value.
    */
   function allowRuleDrop(event: DragEvent<HTMLDivElement>, ruleKey: string): void {
      if (!draggedRule.current) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setDropTargetRule(ruleKey);
   }
   /** Clears an active rule drag without inputs.
    * @returns No value.
    */
   function finishRuleDrag(): void {
      draggedRule.current = null;
      setDraggingRule(null);
      setDropTargetRule(null);
   }
   /** Applies an active drag to its destination row.
    * @param event - Drop event on the destination row.
    * @param ruleKey - Stable key of the destination rule.
    * @returns No value.
    */
   function dropRule(event: DragEvent<HTMLDivElement>, ruleKey: string): void {
      if (!draggedRule.current) return;
      event.preventDefault();
      reorderRule(draggedRule.current, ruleKey);
      finishRuleDrag();
   }
   /** Reorders a rule with the vertical arrow keys.
    * @param event - Keyboard event from the reorder handle.
    * @param ruleKey - Stable key of the focused rule.
    * @returns No value.
    */
   function handleReorderKeyDown(event: KeyboardEvent<HTMLButtonElement>, ruleKey: string): void {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const index = rules.findIndex((rule) => rule.key === ruleKey);
      const target = rules[index + (event.key === 'ArrowUp' ? -1 : 1)];
      if (target) reorderRule(ruleKey, target.key);
   }
   /** Updates a rule in either editor presentation.
    * @param index - Rule position in the ordered draft.
    * @param update - Edited rule fields.
    * @returns No value.
    */
   function changeRule(index: number, update: Partial<TransitionDraft>) {
      setRules((current) =>
         current.map((rule, ruleIndex) => (ruleIndex === index ? { ...rule, ...update } : rule))
      );
      setError(null);
   }
   /** Switches between compact and multiple-rule editing without changing the draft.
    * @returns No value.
    */
   function showMultipleRules() {
      setMultipleRules((current) => !current);
      setSelection(null);
      setError(null);
   }
   /** Toggles rule selection or changes its operation while retaining the marked rules.
    * @param operation - Whether to move or copy the selected rules.
    * @returns No value.
    */
   function toggleRuleSelection(operation: TransitionRuleOperation): void {
      setError(null);
      setSelection((current) =>
         current?.operation === operation
            ? null
            : { operation, ruleIds: current?.ruleIds ?? new Set() }
      );
   }
   /**
    * Changes whether a draft rule is selected for a transfer.
    * @param key - Stable identifier of the draft rule.
    * @param checked - Whether to include the rule.
    * @returns No value.
    */
   function selectRule(key: string, checked: boolean): void {
      setSelection((current) => {
         if (!current) return current;
         const ruleIds = new Set(current.ruleIds);
         if (checked) ruleIds.add(key);
         else ruleIds.delete(key);
         return { ...current, ruleIds };
      });
   }
   /**
    * Starts choosing a destination for selected rules on the canvas.
    * @param operation - Whether to move or duplicate the rules.
    * @param ruleIds - Identifiers of the selected rules.
    * @returns No value.
    */
   function pickRuleDestination(
      operation: TransitionRuleOperation,
      ruleIds: readonly string[]
   ): void {
      setError(null);
      setSelection(null);
      onPickDestination?.(ruleIds, operation);
   }
   /** Appends an empty rule to the current draft.
    * @returns No value.
    */
   function addRule() {
      setRules((current) => [...current, createDraft()]);
      setError(null);
   }
   /** Removes a draft rule while retaining a valid compact selection.
    * @param index - Rule position to remove.
    * @returns No value.
    */
   function removeRule(index: number) {
      if (rules.length <= 1) return;
      const next = rules.filter((_, ruleIndex) => ruleIndex !== index);
      setRules(next);
      if (rules[index].key === compactKey) setCompactKey(next[0].key);
      setError(null);
   }
   /** Applies the validated draft and displays any save error.
    * @param updates - Ordered rules for the current arrow, or an empty list when unchanged.
    * @param repeat - Requests another finite transition after saving.
    * @returns Whether the draft was saved.
    */
   function applyDraft(updates: Transition[], repeat: boolean): boolean {
      const issue = onSave(updates, repeat);
      if (issue) setError({ message: issue });
      return !issue;
   }

   /** Validates and saves the complete edited rule group.
    * @param repeat - Requests another finite transition after saving.
    * @returns No value.
    */
   function save(repeat = false) {
      if (pickedDestination && !rulesChanged) {
         applyDraft([], repeat);
         return;
      }
      if (finite) {
         try {
            const labels = transitionLabels(read);
            const additions = labels
               .filter(
                  (label) =>
                     !machine.transitions.some(
                        (t) =>
                           t.id !== transition?.id && t.from === a && t.to === b && t.read === label
                     )
               )
               .map((label, index): Transition => ({
                  ...transition,
                  id: index === 0 && transition ? transition.id : crypto.randomUUID(),
                  from: a,
                  to: b,
                  read: label,
                  write: '',
                  move: 'R',
               }));
            if (!additions.length || (pickedDestination && additions.length !== labels.length)) {
               setError({ message: 'Esta transición ya existe.' });
               return;
            }
            if (applyDraft(additions, repeat) && repeat) {
               setFiniteRead('');
               setError(null);
            }
         } catch (error) {
            const message =
               error instanceof Error ? error.message : 'Revisa los símbolos de la transición.';
            setError({ message });
         }
         return;
      }
      const updates = validateTuringDraft(rules);
      if (updates) applyDraft(updates, repeat);
   }

   /** Shows a validation error where the associated rule can be edited.
    * @param ruleKey - Stable key of the rule that failed validation.
    * @param message - Message describing what needs correction.
    * @returns No value.
    */
   function showRuleError(ruleKey: string, message: string): void {
      setError({ message, ruleKey });
      if (ruleKey !== compactRule.key) setMultipleRules(true);
   }

   /**
    * Validates an ordered Turing draft before it replaces the existing rules.
    * @param draft - Rules to validate.
    * @returns Normalized transitions, or null when the draft is invalid.
    */
   function validateTuringDraft(draft: TransitionDraft[]): Transition[] | null {
      const origin = machine.transitions.filter((item) => item.from === a && item.to === b);
      const originById = new Map(origin.map((item) => [item.id, item]));
      const otherRules = origin.filter((rule) => !existingIds.has(rule.id));
      const updates = draft.map((rule, index): Transition => ({
         ...(rule.id ? originById.get(rule.id) : undefined),
         id: rule.key,
         from: a,
         to: b,
         read: normalizeRead(rule.read),
         write: normalizeWrite(rule.write),
         move: rule.move,
         ...(index === 0 ? { control: origin[0]?.control } : {}),
      }));
      const signatures = new Set<string>();
      for (const updated of updates) {
         const issue = validateTransition(updated, preferences);
         if (issue) {
            showRuleError(updated.id, issue);
            return null;
         }
         const signature = JSON.stringify([
            updated.from,
            updated.to,
            updated.read,
            updated.write,
            updated.move,
         ]);
         if (signatures.has(signature)) {
            showRuleError(updated.id, 'Esta regla está repetida.');
            return null;
         }
         if (
            otherRules.some(
               (existing) =>
                  existing.read === updated.read &&
                  existing.write === updated.write &&
                  existing.move === updated.move
            )
         ) {
            showRuleError(updated.id, 'Esta regla ya existe.');
            return null;
         }
         signatures.add(signature);
      }
      return updates;
   }
   return (
      <form
         onKeyDown={(event) => {
            if (!event.defaultPrevented && finite && event.key === 'Enter' && event.shiftKey) {
               event.preventDefault();
               save(true);
            }
         }}
         onSubmit={(event) => {
            event.preventDefault();
            if (!selection) save();
         }}
      >
         <PopoverHeading
            data-popover-drag-handle
            className={multipleRules ? 'transition-heading-separated' : ''}
         >
            <span className="transition-endpoints">
               <span className="transition-endpoint">
                  {machine.states.find((s) => s.id === a)?.name}
               </span>
               <FiArrowRight aria-hidden="true" />
               <span className="transition-endpoint">
                  {machine.states.find((s) => s.id === destination)?.name}
               </span>
            </span>
            <div className="popover-heading-actions">
               {!finite && (
                  <IconButton
                     label={multipleRules ? 'Mostrar una regla' : 'Mostrar varias reglas'}
                     active={multipleRules}
                     tooltip
                     onClick={showMultipleRules}
                  >
                     <FiList />
                  </IconButton>
               )}
               {!multipleRules && onPickDestination && compactRule.id && (
                  <>
                     <IconButton
                        label="Mover esta regla"
                        tooltip
                        onClick={() => pickRuleDestination('move', [compactRule.key])}
                     >
                        <FiCornerUpRight />
                     </IconButton>
                     <IconButton
                        label="Copiar esta regla a otro estado"
                        tooltip
                        onClick={() => pickRuleDestination('duplicate', [compactRule.key])}
                     >
                        <FiCopy />
                     </IconButton>
                  </>
               )}
               <IconButton label="Cerrar transición" tooltip onClick={requestClose}>
                  <FiX />
               </IconButton>
            </div>
         </PopoverHeading>
         {pickedDestination?.operation === 'duplicate' && (
            <p className="field-hint">
               Al guardar, se copiarán las reglas seleccionadas en{' '}
               {machine.states.find((state) => state.id === pickedDestination.stateId)?.name}.
            </p>
         )}
         {!multipleRules ? (
            <>
               <div className="transition-expression">
                  {finite ? (
                     <FiniteTransitionInput value={read} onChange={setFiniteRead} />
                  ) : (
                     <>
                        <CharacterInput
                           aria-label="Leer"
                           autoFocus
                           value={read}
                           placeholder="□"
                           onChange={(e) => changeRule(compactIndex, { read: e.target.value })}
                           spellCheck={false}
                        />
                        <span>;</span>
                        <CharacterInput
                           aria-label="Escribir"
                           value={write}
                           placeholder="□"
                           onChange={(e) => changeRule(compactIndex, { write: e.target.value })}
                           spellCheck={false}
                        />
                        <span>,</span>
                        <MovementControl
                           label="Movimiento"
                           value={move}
                           allowStay={preferences.allowStay}
                           onChange={(value) => changeRule(compactIndex, { move: value })}
                        />
                     </>
                  )}
                  <IconButton
                     label={saveLabel}
                     className={finite && !pickedDestination ? undefined : saveClassName}
                     onClick={() => save()}
                  >
                     <FiCheck />
                  </IconButton>
                  {onDelete && (finite || compactRule.id === transition?.id) && (
                     <IconButton label="Eliminar transición" onClick={onDelete}>
                        <FiTrash2 />
                     </IconButton>
                  )}
               </div>
               {error?.ruleKey && (
                  <p role="alert" className="field-error transition-rule-error">
                     {error.message}
                  </p>
               )}
               {hasCurvature && (
                  <div className="transition-multiple-toggle">
                     {onStraighten && (
                        <Button variant="subtle" onClick={onStraighten}>
                           <FiMinus />
                           Quitar curvatura
                        </Button>
                     )}
                  </div>
               )}
            </>
         ) : (
            <>
               <div className="transition-multiple-heading">
                  <strong>Reglas</strong>
                  <div className="popover-heading-actions">
                     {onPickDestination && (
                        <>
                           <IconButton
                              label="Copiar reglas a otro estado"
                              active={selection?.operation === 'duplicate'}
                              tooltip
                              onClick={() => toggleRuleSelection('duplicate')}
                           >
                              <FiCopy />
                           </IconButton>
                           <IconButton
                              label="Mover reglas a otro estado"
                              active={selection?.operation === 'move'}
                              tooltip
                              onClick={() => toggleRuleSelection('move')}
                           >
                              <LuRoute />
                           </IconButton>
                        </>
                     )}
                     {selection ? (
                        <Button
                           variant="subtle"
                           data-tooltip={
                              allRulesSelected
                                 ? 'Deseleccionar todas las reglas'
                                 : 'Seleccionar todas las reglas'
                           }
                           onClick={() =>
                              setSelection({
                                 ...selection,
                                 ruleIds: allRulesSelected
                                    ? new Set()
                                    : new Set(rules.map((rule) => rule.key)),
                              })
                           }
                        >
                           {allRulesSelected ? 'Deseleccionar todas' : 'Seleccionar todas'}
                        </Button>
                     ) : (
                        <Button
                           variant="subtle"
                           data-tooltip="Agregar una regla a esta flecha"
                           onClick={addRule}
                        >
                           <FiPlus />
                           Agregar fila
                        </Button>
                     )}
                  </div>
               </div>
               <div
                  className="transition-rules-scroll"
                  role="group"
                  aria-label="Reglas de transición"
               >
                  {rules.map((rule, index) => (
                     <div
                        key={rule.key}
                        ref={error?.ruleKey === rule.key ? invalidRow : undefined}
                        className="transition-rule-row"
                        role="group"
                        aria-label={`Regla ${index + 1}`}
                        aria-describedby={error?.ruleKey === rule.key ? errorId : undefined}
                        data-dragging={draggingRule === rule.key || undefined}
                        data-drop-target={dropTargetRule === rule.key || undefined}
                        onDragOver={(event) => allowRuleDrop(event, rule.key)}
                        onDrop={(event) => dropRule(event, rule.key)}
                     >
                        <div className="transition-expression">
                           <CharacterInput
                              aria-label={`Leer regla ${index + 1}`}
                              autoFocus={index === 0}
                              value={rule.read}
                              placeholder="□"
                              spellCheck={false}
                              onChange={(e) => changeRule(index, { read: e.target.value })}
                           />
                           <span>;</span>
                           <CharacterInput
                              aria-label={`Escribir regla ${index + 1}`}
                              value={rule.write}
                              placeholder="□"
                              spellCheck={false}
                              onChange={(e) => changeRule(index, { write: e.target.value })}
                           />
                           <span>,</span>
                           <MovementControl
                              label={`Movimiento regla ${index + 1}`}
                              value={rule.move}
                              allowStay={preferences.allowStay}
                              onChange={(value) => changeRule(index, { move: value })}
                           />
                           {selection ? (
                              <input
                                 type="checkbox"
                                 className="m-0 size-icon shrink-0 cursor-pointer accent-accent"
                                 aria-label={`Seleccionar regla ${index + 1}`}
                                 checked={selection.ruleIds.has(rule.key)}
                                 onChange={(event) => selectRule(rule.key, event.target.checked)}
                              />
                           ) : (
                              <>
                                 <IconButton
                                    label={`Reordenar regla ${index + 1}`}
                                    className="rule-drag-handle"
                                    aria-keyshortcuts="ArrowUp ArrowDown"
                                    disabled={rules.length === 1}
                                    draggable={rules.length > 1}
                                    onDragStart={(event) => startRuleDrag(event, rule.key)}
                                    onDragEnd={finishRuleDrag}
                                    onKeyDown={(event) => handleReorderKeyDown(event, rule.key)}
                                 >
                                    <LuGripVertical />
                                 </IconButton>
                                 <IconButton
                                    label={`Eliminar regla ${index + 1}`}
                                    disabled={rules.length === 1}
                                    onClick={() => removeRule(index)}
                                 >
                                    <FiX />
                                 </IconButton>
                              </>
                           )}
                        </div>
                        {error?.ruleKey === rule.key && (
                           <p
                              id={errorId}
                              role="alert"
                              className="field-error transition-rule-error"
                           >
                              {error.message}
                           </p>
                        )}
                     </div>
                  ))}
               </div>
               <div className="transition-multiple-actions">
                  {selection ? (
                     <>
                        <Button
                           variant="subtle"
                           data-tooltip="Cancelar selección de reglas"
                           onClick={() => setSelection(null)}
                        >
                           Cancelar
                        </Button>
                        <Button
                           variant="primary"
                           data-tooltip={
                              selection.operation === 'duplicate'
                                 ? 'Elegir dónde copiar las reglas'
                                 : 'Elegir dónde mover las reglas'
                           }
                           disabled={!selection.ruleIds.size}
                           onClick={(event) => {
                              // The footer restores the submit button before this click finishes.
                              event.preventDefault();
                              pickRuleDestination(selection.operation, [...selection.ruleIds]);
                           }}
                        >
                           Elegir destino
                        </Button>
                     </>
                  ) : (
                     <>
                        {hasCurvature && onStraighten && (
                           <Button variant="subtle" className="mr-auto" onClick={onStraighten}>
                              <FiMinus />
                              Quitar curvatura
                           </Button>
                        )}
                        <Button
                           type="submit"
                           variant="primary"
                           data-tooltip="Guardar los cambios de esta flecha"
                        >
                           Guardar cambios
                        </Button>
                     </>
                  )}
               </div>
            </>
         )}
         {error && !error.ruleKey && (
            <p role="alert" className="field-error">
               {error.message}
            </p>
         )}
         {confirmClose && (
            <UnsavedChangesDialog
               onSave={() => {
                  setConfirmClose(false);
                  save();
               }}
               onDiscard={onClose}
               onCancel={() => setConfirmClose(false)}
            />
         )}
      </form>
   );
}
