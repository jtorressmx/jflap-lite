import type { Machine, Transition } from '@/domain/model';
import { machineKind, nextStateId } from '@/domain/model';
import { normalizeRead, normalizeWrite } from '@/domain/turing';

export type TransitionRuleOperation = 'move' | 'duplicate';

/**
 * Checks whether a rule would duplicate one already at its new destination.
 * @param machine - Current machine containing the destination rules.
 * @param updates - Rules with their proposed destination.
 * @returns Whether an equivalent rule is already present at the destination.
 */
function hasTransitionRuleConflict(machine: Machine, updates: readonly Transition[]): boolean {
   const finite = machineKind(machine) === 'fa';
   return updates.some((rule) =>
      machine.transitions.some(
         (existing) =>
            existing.from === rule.from &&
            existing.to === rule.to &&
            (finite
               ? existing.read === rule.read
               : normalizeRead(existing.read) === normalizeRead(rule.read) &&
                 normalizeWrite(existing.write) === normalizeWrite(rule.write) &&
                 existing.move === rule.move)
      )
   );
}

/**
 * Moves or duplicates selected rules at a new destination.
 * @param machine - Current machine with the original transition.
 * @param source - One rule identifying the original transition group.
 * @param destinationId - Identifier of the new destination state.
 * @param ruleIds - Identifiers of the rules selected for transfer.
 * @param operation - Whether to move the originals or insert copies with new identifiers.
 * @returns The updated transitions and transferred identifiers, or the reason the operation failed.
 */
export function transferTransitionRules(
   machine: Machine,
   source: Transition,
   destinationId: string,
   ruleIds: readonly string[],
   operation: TransitionRuleOperation
): { transitions: Transition[]; transferredIds: string[] } | 'duplicate' | 'missing' {
   const transitions = machine.transitions;
   if (!machine.states.some((state) => state.id === destinationId)) return 'missing';
   const originRules = transitions.filter(
      (item) => item.from === source.from && item.to === source.to
   );
   const selectedIds = new Set(ruleIds);
   const selectedRules = originRules.filter((rule) => selectedIds.has(rule.id));
   if (!selectedRules.length || selectedRules.length !== selectedIds.size) return 'missing';
   if (destinationId === source.to)
      return operation === 'duplicate'
         ? 'duplicate'
         : { transitions, transferredIds: [...selectedIds] };
   const destinationRules = transitions.filter(
      (item) => item.from === source.from && item.to === destinationId
   );
   const destination = destinationRules[0];
   const lastAtDestination = destinationRules.at(-1);
   const duplicating = operation === 'duplicate';
   const transferred = selectedRules.map((item) => ({
      ...item,
      id: duplicating ? crypto.randomUUID() : item.id,
      to: destinationId,
      control: destination?.control,
   }));
   if (hasTransitionRuleConflict(machine, transferred)) return 'duplicate';
   const firstRemaining = originRules.find((rule) => !selectedIds.has(rule.id));
   const lastAtOrigin = originRules.at(-1);
   const updated = transitions.flatMap((item) => {
      if (item === lastAtDestination) return [item, ...transferred];
      if (duplicating)
         return !lastAtDestination && item === lastAtOrigin ? [item, ...transferred] : [item];
      if (item === selectedRules[0] && !destination) return transferred;
      if (selectedIds.has(item.id)) return [];
      if (item === firstRemaining && item !== originRules[0])
         return [{ ...item, control: originRules[0].control }];
      return [item];
   });
   return { transitions: updated, transferredIds: transferred.map((rule) => rule.id) };
}

/**
 * Removes selected graph elements and transitions attached to removed states.
 * @param machine - Source machine.
 * @param selected - Selected element identifiers.
 * @returns A machine without the selected elements.
 */
export function deleteElements(machine: Machine, selected: string[]): Machine {
   return {
      ...machine,
      states: machine.states.filter((state) => !selected.includes(state.id)),
      transitions: machine.transitions.filter(
         (transition) =>
            !selected.includes(transition.id) &&
            !selected.includes(transition.from) &&
            !selected.includes(transition.to)
      ),
      notes: machine.notes.filter((note) => !selected.includes(note.id)),
   };
}
/**
 * Copies selected states and the transitions connecting them.
 * @param machine - Source machine.
 * @param selected - Selected element identifiers.
 * @returns The updated machine and identifiers of the copied states.
 */
export function duplicateElements(
   machine: Machine,
   selected: string[]
): { machine: Machine; selected: string[] } {
   const ids = new Map<string, string>();
   const result = { ...machine, states: [...machine.states] };
   for (const state of machine.states.filter((item) => selected.includes(item.id))) {
      const id = nextStateId(result);
      ids.set(state.id, id);
      result.states.push({
         ...state,
         id,
         name: state.name + '′',
         x: state.x + 45,
         y: state.y + 45,
         initial: false,
      });
   }
   result.transitions = [
      ...machine.transitions,
      ...machine.transitions.flatMap((transition) => {
         const from = ids.get(transition.from);
         const to = ids.get(transition.to);
         return from === undefined || to === undefined
            ? []
            : [
                 {
                    ...transition,
                    id: crypto.randomUUID(),
                    from,
                    to,
                    control: transition.control
                       ? { x: transition.control.x + 45, y: transition.control.y + 45 }
                       : undefined,
                 },
              ];
      }),
   ];
   return { machine: result, selected: [...ids.values()] };
}
/**
 * Appends another machine below the first diagram, retaining the first initial state.
 * @param machine - Primary machine.
 * @param second - Machine of the same kind to append.
 * @returns A new machine containing both diagrams.
 */
export function combineMachines(machine: Machine, second: Machine): Machine {
   const ids = new Map<string, string>();
   const result = { ...structuredClone(machine), name: machine.name + ' + ' + second.name };
   const bottom = Math.max(0, ...machine.states.map((state) => state.y)) + 130;
   for (const state of second.states) {
      const id = nextStateId(result);
      ids.set(state.id, id);
      result.states.push({ ...state, id, name: 'q' + id, initial: false, y: state.y + bottom });
   }
   result.transitions.push(
      ...second.transitions.map((transition) => {
         const from = ids.get(transition.from);
         const to = ids.get(transition.to);
         if (from === undefined || to === undefined)
            throw new Error('Transition references an unknown state.');
         return {
            ...transition,
            id: crypto.randomUUID(),
            from,
            to,
            control: transition.control
               ? { x: transition.control.x, y: transition.control.y + bottom }
               : undefined,
         };
      })
   );
   return result;
}
/**
 * Restores positions and transition control points from a saved diagram.
 * @param machine - Current machine, whose graph elements are retained.
 * @param saved - Layout snapshot to restore.
 * @returns The current machine with matching element positions restored.
 */
export function restoreLayout(machine: Machine, saved: Machine): Machine {
   return {
      ...machine,
      states: machine.states.map((state) => {
         const position = saved.states.find((item) => item.id === state.id);
         return position ? { ...state, x: position.x, y: position.y } : state;
      }),
      transitions: machine.transitions.map((transition) => ({
         ...transition,
         control: saved.transitions.find((item) => item.id === transition.id)?.control,
      })),
      notes: machine.notes.map((note) => {
         const position = saved.notes.find((item) => item.id === note.id);
         return position ? { ...note, x: position.x, y: position.y } : note;
      }),
   };
}
