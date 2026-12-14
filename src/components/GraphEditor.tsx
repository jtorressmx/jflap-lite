import type {
   KeyboardEvent as ReactKeyboardEvent,
   MouseEvent as ReactMouseEvent,
   PointerEvent as ReactPointerEvent,
} from 'react';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';

import { StateProperties } from '@/components/graph/StateProperties';
import {
   TransitionProperties,
   type TransitionEditorHandle,
} from '@/components/graph/TransitionProperties';
import { Button } from '@/components/ui/Button';
import { Popover } from '@/components/ui/Popover';
import { transferTransitionRules, type TransitionRuleOperation } from '@/domain/graphEditing';
import type { Machine, Preferences } from '@/domain/model';
import {
   defaultPreferences,
   machineKind,
   machineTitle,
   movementSymbol,
   nextStateId,
} from '@/domain/model';
import { shortcutLabel } from '@/lib/shortcuts';
import { readTransitionAppearance } from '@/lib/transitionAppearance';
import { layoutTransitionLabels, transitionLabelWidth } from '@/lib/transitionLabelLayout';

type Point = { x: number; y: number };
type Tool = 'select' | 'state' | 'transition' | 'delete' | 'note';
type State = Machine['states'][number];
type Transition = Machine['transitions'][number];
type Props = {
   readOnly?: boolean;
   emptySymbol?: 'ε' | 'λ';
   editRequest?: {
      type: 'state' | 'transition';
      id?: string;
      from?: string;
      to?: string;
   } | null;
   onEditComplete?: () => void;
   preferences?: Preferences;
   machine: Machine;
   tool: Tool;
   selected: string[];
   onSelect: (ids: string[]) => void;
   onChange: (machine: Machine, commit?: boolean) => void;
   onNotePlaced?: () => void;
   onEditNote: (id: string) => void;
   activeStates?: string[];
   activeTransition?: string;
   followCamera?: boolean;
   simulationOpen?: boolean;
   followState?: string;
   followedTransitions?: string[];
   highlightStates?: string[];
   showLabels: boolean;
   highlightInitialFinalStates?: boolean;
   createStatesOnDoubleClick?: boolean;
   zoom: number;
   fitPadding?: number;
   fitScale?: number;
   minimumZoom?: number;
   panOnly?: boolean;
   onZoom: (zoom: number) => void;
   fitKey: number;
   stateScale?: number;
};
type Drag = {
   mode: 'pan' | 'move' | 'box' | 'control' | 'connect';
   button: number;
   start: Point;
   screen: Point;
   pan: Point;
   original: Machine;
   ids: string[];
   moved: boolean;
   current?: Point;
   additive?: boolean;
};

const symbol = (value: string) => (value === '' ? '□' : value);
/** Reads resolved graph text sizes and row spacing from the shared theme.
 * Takes no input.
 * @returns Current transition metrics and note layout dimensions.
 */
function readGraphTextLayout() {
   const style = getComputedStyle(document.documentElement);
   return {
      ...readTransitionAppearance(),
      note: {
         maxWidth: Number.parseFloat(style.getPropertyValue('--graph-note-max-width')),
         padding: Number.parseFloat(style.getPropertyValue('--graph-note-padding')),
         lineHeight: Number.parseFloat(style.getPropertyValue('--graph-note-line-height')),
         fontSize: Number.parseFloat(style.getPropertyValue('--font-size-sm')),
         radius: Number.parseFloat(style.getPropertyValue('--radius-md')),
      },
   };
}
/** Replaces an edited finite transition or an ordered Turing rule group.
 * @param machine - Current machine snapshot.
 * @param updates - Ordered rules to save; an empty list leaves transitions unchanged.
 * @param editedId - Identifier of an existing transition in the edited group, if any.
 * @returns Updated transitions with unrelated groups and rule identifiers retained.
 */
function replaceTransitionRules(
   machine: Machine,
   updates: Transition[],
   editedId?: string
): Transition[] {
   const target = updates[0];
   if (!target) return machine.transitions;
   const finite = machineKind(machine) === 'fa';
   let inserted = false;
   const next = machine.transitions.flatMap((item) => {
      const matches = finite
         ? item.id === editedId
         : item.from === target.from && item.to === target.to;
      if (!matches) return [item];
      if (inserted) return [];
      inserted = true;
      return updates;
   });
   return inserted ? next : [...next, ...updates];
}
/** Wraps note paragraphs without changing their stored text.
 * @param text - Original note content.
 * @param columns - Maximum approximate characters per line.
 * @returns Display lines with explicit paragraph breaks preserved.
 */
function wrapNote(text: string, columns: number): string[] {
   if (!text.trim()) return ['Nota'];
   return text.split('\n').flatMap((paragraph) => {
      const lines: string[] = [];
      let remaining = paragraph;
      while (remaining.length > columns) {
         const space = remaining.lastIndexOf(' ', columns);
         const boundary = space > 0 ? space : columns;
         lines.push(remaining.slice(0, boundary));
         remaining = remaining.slice(boundary).trimStart();
      }
      return [...lines, remaining];
   });
}
function transitionText(transition: Transition, finite = false, emptySymbol = 'ε') {
   if (finite) return transition.read || emptySymbol;
   const read = Array.isArray(transition.read) ? transition.read : [transition.read];
   const write = Array.isArray(transition.write) ? transition.write : [transition.write];
   const move = Array.isArray(transition.move) ? transition.move : [transition.move];
   return read
      .map(
         (value, index) =>
            `${symbol(value)}; ${symbol(write[index] ?? '')}, ${movementSymbol(move[index] ?? 'S')}`
      )
      .join(' | ');
}

/** Computes the clipped path and text anchor for a transition group.
 * @param from - Source state.
 * @param to - Destination state.
 * @param reverse - Whether a transition in the opposite direction exists.
 * @param transition - Transition providing an optional curve control point.
 * @param radius - Radius of the displayed states.
 * @param labelScale - Diagram label geometry multiplier.
 * @returns The edge path, control point, and label geometry.
 */
function edgeGeometry(
   from: State,
   to: State,
   reverse: boolean,
   transition: Transition,
   radius: number,
   labelScale = 1
) {
   const control = (transition as Transition & { control?: Point }).control;
   if (from.id === to.id) {
      const top = control ?? { x: from.x, y: from.y - radius - 50 * labelScale };
      return {
         path: `M ${from.x - radius * 0.707} ${from.y - radius * 0.707} C ${top.x - 48 * labelScale} ${top.y - 28 * labelScale}, ${top.x + 48 * labelScale} ${top.y - 28 * labelScale}, ${from.x + radius * 0.707} ${from.y - radius * 0.707}`,
         label: { x: top.x + 82 * labelScale, y: top.y + 24 * labelScale },
         control: top,
         curve: null,
      };
   }
   const dx = to.x - from.x;
   const dy = to.y - from.y;
   const length = Math.hypot(dx, dy) || 1;
   const bend = reverse ? 44 * labelScale : 0;
   const midpoint = control ?? {
      x: (from.x + to.x) / 2 - (dy / length) * bend,
      y: (from.y + to.y) / 2 + (dx / length) * bend,
   };
   const firstAngle = Math.atan2(midpoint.y - from.y, midpoint.x - from.x);
   const lastAngle = Math.atan2(to.y - midpoint.y, to.x - midpoint.x);
   const start = {
      x: from.x + Math.cos(firstAngle) * (radius + 0.5 * labelScale),
      y: from.y + Math.sin(firstAngle) * (radius + 0.5 * labelScale),
   };
   const end = {
      x: to.x - Math.cos(lastAngle) * (radius + 1.5 * labelScale),
      y: to.y - Math.sin(lastAngle) * (radius + 1.5 * labelScale),
   };
   return {
      path: `M ${start.x} ${start.y} Q ${midpoint.x} ${midpoint.y} ${end.x} ${end.y}`,
      label: {
         x: (start.x + 2 * midpoint.x + end.x) / 4,
         y: (start.y + 2 * midpoint.y + end.y) / 4 - 12 * labelScale,
      },
      control: midpoint,
      curve: { start, control: midpoint, end },
   };
}

function connectionPreviewPath(
   from: State,
   cursor: Point,
   target: State | undefined,
   radius: number,
   labelScale: number
) {
   if (target?.id === from.id) {
      const top = { x: from.x, y: from.y - radius - 50 * labelScale };
      return `M ${from.x - radius * 0.707} ${from.y - radius * 0.707} C ${top.x - 48 * labelScale} ${top.y - 28 * labelScale}, ${top.x + 48 * labelScale} ${top.y - 28 * labelScale}, ${from.x + radius * 0.707} ${from.y - radius * 0.707}`;
   }

   const destination = target ?? cursor;
   const control = {
      x: (from.x + destination.x) / 2,
      y: Math.min(from.y, destination.y) - radius - 48 * labelScale,
   };
   const startAngle = Math.atan2(control.y - from.y, control.x - from.x);
   const start = {
      x: from.x + Math.cos(startAngle) * (radius + 0.5 * labelScale),
      y: from.y + Math.sin(startAngle) * (radius + 0.5 * labelScale),
   };
   let end = cursor;
   if (target) {
      const endAngle = Math.atan2(control.y - target.y, control.x - target.x);
      end = {
         x: target.x + Math.cos(endAngle) * (radius + 1.5 * labelScale),
         y: target.y + Math.sin(endAngle) * (radius + 1.5 * labelScale),
      };
   }
   return `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`;
}

/**
 * Shows the interactive machine diagram editor.
 * @param props - Component options.
 * @param [props.readOnly=false] - Disables diagram editing when enabled.
 * @param [props.emptySymbol=ε] - Symbol used to display the empty string.
 * @param props.machine - Machine used by the component.
 * @param props.tool - Selected tool.
 * @param props.selected - Identifiers of selected elements; none by default.
 * @param props.onSelect - Receives the identifiers of the newly selected elements.
 * @param props.onChange - Receives the updated machine and an optional flag confirming the change.
 * @param [props.onNotePlaced] - Reports that a new note was placed; receives no arguments.
 * @param props.onEditNote - Receives the identifier of the note requested for editing.
 * @param [props.editRequest] - Optional external edit request; null means no request.
 * @param props.editRequest.type - Kind of element requested for editing.
 * @param [props.editRequest.id] - Identifier of the existing element requested for editing.
 * @param [props.editRequest.from] - Source state identifier for a new transition.
 * @param [props.editRequest.to] - Destination state identifier for a new transition.
 * @param [props.onEditComplete] - Reports that the external edit request was handled; receives no arguments.
 * @param [props.preferences] - Editing preferences; defaults are used when omitted.
 * @param [props.activeStates] - Active state identifiers; none by default.
 * @param [props.activeTransition] - Optional active transition identifier.
 * @param [props.followCamera=false] - Allows the view to follow simulation activity.
 * @param [props.followState] - Optional identifier of the state the view should follow.
 * @param [props.followedTransitions] - Identifiers of transitions to follow; none by default.
 * @param [props.highlightStates] - Identifiers of highlighted states; none by default.
 * @param props.showLabels - Whether state labels are displayed.
 * @param [props.highlightInitialFinalStates=false] - Whether initial and final states use the palette accent outline.
 * @param [props.createStatesOnDoubleClick=true] - Whether a background double-click creates a state.
 * @param props.zoom - Current diagram zoom factor.
 * @param [props.fitPadding] - Optional margin around the diagram when fitting it to the viewport.
 * @param [props.fitScale=1] - Scale multiplier applied after fitting the diagram.
 * @param [props.minimumZoom] - Optional lower zoom bound for fitting and wheel interactions.
 * @param [props.panOnly=false] - Restricts pointer interactions to moving and zooming the view.
 * @param [props.simulationOpen=false] - Keeps simulation framing at a readable scale.
 * @param props.onZoom - Receives the requested zoom factor.
 * @param props.fitKey - Changing this value requests fitting the diagram to the available area.
 * @param [props.stateScale=1] - State size multiplier.
 * @returns The interactive diagram editor.
 */
function GraphEditor({
   readOnly = false,
   emptySymbol = 'ε',
   machine,
   tool,
   selected,
   onSelect,
   onChange,
   onNotePlaced,
   onEditNote,
   editRequest,
   onEditComplete,
   preferences = defaultPreferences,
   activeStates = [],
   activeTransition,
   followCamera = false,
   followState,
   followedTransitions = [],
   highlightStates = [],
   showLabels,
   highlightInitialFinalStates = false,
   createStatesOnDoubleClick = true,
   zoom,
   fitPadding,
   fitScale = 1,
   minimumZoom,
   panOnly = false,
   simulationOpen = false,
   onZoom,
   fitKey,
   stateScale = 1,
}: Props) {
   const [editor, setEditor] = useState<{
      kind: 'state' | 'transition';
      id?: string;
      from?: string;
      to?: string;
      destination?: {
         stateId: string;
         ruleIds: readonly string[];
         operation: TransitionRuleOperation;
      };
      x: number;
      y: number;
   } | null>(null);
   const [destinationPick, setDestinationPick] = useState<{
      id: string;
      ruleIds: readonly string[];
      operation: TransitionRuleOperation;
      resumeEditor: boolean;
      error?: string;
   } | null>(null);
   const [preview, setPreview] = useState<Point | null>(null);
   const suppressContext = useRef(false);
   const transitionEditor = useRef<TransitionEditorHandle>(null);
   function anchor(location: Point) {
      return {
         x: location.x * zoom + pan.x + stateRadius * zoom,
         y: location.y * zoom + pan.y - stateRadius * zoom,
      };
   }
   /**
    * Opens state properties when the graph accepts edits.
    * @param id - State to edit.
    * @returns No value.
    */
   function onEditState(id: string) {
      if (readOnly || destinationPick) return;
      const state = machine.states.find((s) => s.id === id);
      if (state) setEditor({ kind: 'state', id, ...anchor(state) });
   }
   /**
    * Opens the editor for an existing transition.
    * @param id - Identifier of the transition to edit.
    * @returns No value.
    */
   function onEditTransition(id: string) {
      if (readOnly || destinationPick) return;
      const transition = machine.transitions.find((t) => t.id === id);
      if (!transition) return;
      const from = machine.states.find((s) => s.id === transition.from),
         to = machine.states.find((s) => s.id === transition.to);
      if (from && to) {
         const at = edgeGeometry(
            from,
            to,
            machine.transitions.some((t) => t.from === to.id && t.to === from.id),
            transition,
            stateRadius,
            labelScale
         ).label;
         setEditor({
            kind: 'transition',
            id,
            x: at.x * zoom + pan.x - 140,
            y: at.y * zoom + pan.y - 100,
         });
      }
   }
   function onCreateTransition(from: string, to: string) {
      const a = machine.states.find((s) => s.id === from),
         b = machine.states.find((s) => s.id === to);
      if (!a || !b) return;
      const at = edgeGeometry(
         a,
         b,
         machine.transitions.some((t) => t.from === to && t.to === from),
         { id: 'preview', from, to, read: '', write: '', move: 'R' },
         stateRadius,
         labelScale
      ).label;
      setEditor({
         kind: 'transition',
         from,
         to,
         x: at.x * zoom + pan.x - 140,
         y: at.y * zoom + pan.y - 100,
      });
      setPreview(null);
   }
   const svg = useRef<SVGSVGElement>(null);
   const container = useRef<HTMLDivElement>(null);
   const drag = useRef<Drag | null>(null);
   const space = useRef(false);
   const didFit = useRef(false);
   const previousZoom = useRef(zoom);
   const previousSize = useRef({ width: 0, height: 0 });
   const previousFitKey = useRef(fitKey);
   const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
   const [size, setSize] = useState({ width: 0, height: 0 });
   const [transitionFrom, setTransitionFrom] = useState<string | null>(null);
   const pickedTransition = destinationPick
      ? machine.transitions.find((transition) => transition.id === destinationPick.id)
      : undefined;
   const connectionFrom = pickedTransition?.from ?? transitionFrom;
   const [box, setBox] = useState<{ start: Point; end: Point } | null>(null);
   const [panning, setPanning] = useState(false);
   const markerId = useId().replace(/:/g, '');
   const labelScale = 1;
   const radius = useMemo(
      () =>
         Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--graph-state-radius')
         ) || 20,
      []
   );
   const haloGap = useMemo(
      () =>
         Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--graph-state-halo-gap')
         ) || 3,
      []
   );
   const stateRadius = radius * stateScale;
   const [textLayout, setTextLayout] = useState(readGraphTextLayout);
   useEffect(() => {
      /** Refreshes graph text metrics after appearance changes without inputs.
       * @returns No value.
       */
      function refreshTextLayout(): void {
         setTextLayout(readGraphTextLayout());
      }
      refreshTextLayout();
      window.addEventListener('jflap-settings-changed', refreshTextLayout);
      return () => window.removeEventListener('jflap-settings-changed', refreshTextLayout);
   }, []);
   const noteLayout = textLayout.note;
   const live = useRef({
      machine,
      selected,
      onSelect,
      onChange,
      zoom,
      onZoom,
      pan,
      fitPadding,
      fitScale,
      minimumZoom,
   });
   live.current = {
      machine,
      selected,
      onSelect,
      onChange,
      zoom,
      onZoom,
      pan,
      fitPadding,
      fitScale,
      minimumZoom,
   };

   /**
    * Opens the requested editor using the current diagram coordinates.
    * Takes no input.
    * @returns No value.
    */
   const handleEditRequest = useEffectEvent(() => {
      if (!editRequest) return;
      if (editRequest.type === 'state' && editRequest.id) onEditState(editRequest.id);
      else if (editRequest.id) onEditTransition(editRequest.id);
      else if (editRequest.from && editRequest.to)
         onCreateTransition(editRequest.from, editRequest.to);
      onEditComplete?.();
   });
   useEffect(() => {
      handleEditRequest();
   }, [editRequest]);

   useEffect(() => {
      const element = container.current;
      if (!element) return;
      const observer = new ResizeObserver(([entry]) =>
         setSize({
            width: entry.contentRect.width,
            height: entry.contentRect.height,
         })
      );
      observer.observe(element);
      return () => observer.disconnect();
   }, []);

   /**
    * Fits the current diagram to the available viewport.
    * Takes no input.
    * @returns No value.
    */
   const fitDiagram = useEffectEvent(() => {
      if (size.width <= 0 || size.height <= 0) return;
      const all = [...machine.states, ...machine.notes];
      const horizontalPadding = live.current.fitPadding ?? 100;
      const topPadding = live.current.fitPadding ?? 90;
      const bottomPadding = live.current.fitPadding ?? 65;
      const minX = all.length ? Math.min(...all.map((item) => item.x)) - horizontalPadding : 0;
      const maxX = all.length ? Math.max(...all.map((item) => item.x)) + horizontalPadding : 800;
      const minY = all.length ? Math.min(...all.map((item) => item.y)) - topPadding : 0;
      const maxY = all.length ? Math.max(...all.map((item) => item.y)) + bottomPadding : 500;
      const fittedZoom = Math.min(
         1.35,
         Math.max(
            live.current.minimumZoom ?? 0.25,
            Math.min(size.width / (maxX - minX), size.height / (maxY - minY)) *
               0.88 *
               live.current.fitScale
         )
      );
      const nextZoom =
         simulationOpen && !didFit.current ? Math.max(0.75, Math.min(1, fittedZoom)) : fittedZoom;
      previousZoom.current = nextZoom;
      onZoom(nextZoom);
      setPan({
         x: size.width / 2 - ((minX + maxX) / 2) * nextZoom,
         y: size.height / 2 - ((minY + maxY) / 2) * nextZoom,
      });
      didFit.current = true;
      // A new fit request deliberately fits the current document, not every edit.
   });
   /** Preserves the viewed diagram center when the viewport changes.
    * @returns No value.
    */
   const resizeViewport = useEffectEvent(() => {
      if (size.width <= 0 || size.height <= 0) return;
      if (!didFit.current || previousFitKey.current !== fitKey) {
         previousFitKey.current = fitKey;
         fitDiagram();
      } else {
         const before = previousSize.current;
         setPan((current) => ({
            x: current.x + (size.width - before.width) / 2,
            y: current.y + (size.height - before.height) / 2,
         }));
      }
      previousSize.current = size;
   });
   useEffect(() => {
      resizeViewport();
   }, [fitKey, size.width, size.height]);
   /** Enters simulation at a readable scale without fitting the whole graph.
    * @returns No value.
    */
   const frameSimulation = useEffectEvent(() => {
      if (simulationOpen && didFit.current) onZoom(Math.max(0.75, Math.min(1, zoom)));
   });
   useEffect(() => {
      frameSimulation();
   }, [simulationOpen]);

   useEffect(() => {
      if (!didFit.current || previousZoom.current === zoom) return;
      const factor = zoom / previousZoom.current;
      setPan((point) => ({
         x: size.width / 2 - (size.width / 2 - point.x) * factor,
         y: size.height / 2 - (size.height / 2 - point.y) * factor,
      }));
      previousZoom.current = zoom;
   }, [zoom, size.width, size.height]);

   useEffect(() => {
      const width = Math.max(size.width, svg.current?.clientWidth ?? 0);
      const height = Math.max(size.height, svg.current?.clientHeight ?? 0);
      if (!followCamera || !followState || !width || !height) return;
      const state = machine.states.find((item) => item.id === followState);
      if (!state) return;
      setPan((current) => {
         const screenX = state.x * zoom + current.x;
         const screenY = state.y * zoom + current.y;
         const dx = Math.max(width * 0.25, Math.min(width * 0.75, screenX)) - screenX;
         const dy = Math.max(height * 0.4, Math.min(height * 0.6, screenY)) - screenY;
         return Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5
            ? current
            : { x: current.x + dx, y: current.y + dy };
      });
   }, [followCamera, followState, machine.states, size.width, size.height, zoom]);

   useEffect(() => {
      const element = svg.current;
      if (!element) return;
      const wheel = (event: WheelEvent) => {
         event.preventDefault();
         const factor =
            event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
         if (event.ctrlKey) {
            const current = live.current;
            const rect = element.getBoundingClientRect();
            const pointer = {
               x: event.clientX - rect.left,
               y: event.clientY - rect.top,
            };
            const delta = event.deltaY * factor;
            const zoomDelta = delta / (1 + Math.abs(delta) / 24);
            const next = Math.max(
               current.minimumZoom ?? 0.2,
               Math.min(3, current.zoom * Math.exp(-zoomDelta * 0.01))
            );
            const ratio = next / current.zoom;
            previousZoom.current = next;
            const nextPan = {
               x: pointer.x - (pointer.x - current.pan.x) * ratio,
               y: pointer.y - (pointer.y - current.pan.y) * ratio,
            };
            live.current = { ...current, zoom: next, pan: nextPan };
            setPan(nextPan);
            current.onZoom(next);
            return;
         }
         setPan((current) => ({
            x: current.x - (event.deltaX + (event.shiftKey ? event.deltaY : 0)) * factor,
            y: current.y - (event.shiftKey ? 0 : event.deltaY) * factor,
         }));
      };
      element.addEventListener('wheel', wheel, { passive: false });
      const releaseSpace = (event: KeyboardEvent) => {
         if (event.code === 'Space') {
            space.current = false;
            setPanning(false);
         }
      };
      const blur = () => {
         space.current = false;
         setPanning(false);
      };
      window.addEventListener('keyup', releaseSpace);
      window.addEventListener('blur', blur);
      return () => {
         element.removeEventListener('wheel', wheel);
         window.removeEventListener('keyup', releaseSpace);
         window.removeEventListener('blur', blur);
      };
   }, []);

   useEffect(() => {
      setTransitionFrom(null);
      setDestinationPick(null);
   }, [tool]);
   useEffect(() => {
      if (transitionFrom && !machine.states.some((state) => state.id === transitionFrom))
         setTransitionFrom(null);
   }, [machine.states, transitionFrom]);
   useEffect(() => {
      if (destinationPick && (!pickedTransition || machine.states.length < 2)) {
         setDestinationPick(null);
         setPreview(null);
      }
   }, [destinationPick, machine.states.length, pickedTransition]);

   const grouped = useMemo(() => {
      const groups = new Map<string, Transition[]>();
      for (const transition of machine.transitions) {
         const key = `${transition.from}\u0000${transition.to}`;
         const group = groups.get(key) ?? [];
         group.push(transition);
         groups.set(key, group);
      }
      return [...groups.values()];
   }, [machine.transitions]);

   function point(event: { clientX: number; clientY: number }) {
      const rect = svg.current!.getBoundingClientRect();
      return {
         x: (event.clientX - rect.left - pan.x) / zoom,
         y: (event.clientY - rect.top - pan.y) / zoom,
      };
   }
   /**
    * Starts selecting a destination in the diagram for an existing transition.
    * @param id - Identifier of the original transition.
    * @param ruleIds - Identifiers of the selected rules.
    * @param operation - Whether to move or duplicate the selected rules.
    * @returns No value.
    */
   function beginDestinationPick(
      id: string,
      ruleIds: readonly string[],
      operation: TransitionRuleOperation
   ): void {
      if (
         readOnly ||
         machine.states.length < 2 ||
         !machine.transitions.some((rule) => rule.id === id) ||
         !ruleIds.length
      )
         return;
      const resumeEditor = transitionEditor.current?.hasUnsavedChanges === true;
      if (resumeEditor && editor?.id !== id) {
         transitionEditor.current?.requestClose();
         return;
      }
      if (!resumeEditor) setEditor(null);
      setTransitionFrom(null);
      setPreview(null);
      setDestinationPick({ id, ruleIds, operation, resumeEditor });
      onSelect([...ruleIds]);
      svg.current?.focus();
   }

   /**
    * Ends destination selection and returns focus to the diagram without inputs.
    * @returns No value.
    */
   function cancelDestinationPick(): void {
      setDestinationPick(null);
      setPreview(null);
      svg.current?.focus();
   }

   /**
    * Applies the chosen destination or stages it with pending rule edits.
    * @param stateId - State selected on the graph.
    * @returns No value.
    */
   function chooseDestination(stateId: string): void {
      if (!destinationPick || !pickedTransition) return;
      const { operation, ruleIds } = destinationPick;
      if (operation === 'duplicate' && stateId === pickedTransition.to) {
         setDestinationPick({
            ...destinationPick,
            error: 'Elige otro estado para copiar las reglas.',
         });
         return;
      }
      if (destinationPick.resumeEditor) {
         setEditor(
            (current) =>
               current && {
                  ...current,
                  destination:
                     stateId === pickedTransition.to ? undefined : { stateId, ruleIds, operation },
               }
         );
      } else if (stateId !== pickedTransition.to) {
         const result = transferTransitionRules(
            machine,
            pickedTransition,
            stateId,
            ruleIds,
            operation
         );
         if (typeof result === 'string') {
            setDestinationPick({
               ...destinationPick,
               error:
                  result === 'duplicate'
                     ? 'Ya existe una regla igual en la transición hacia ese estado. Elige otro destino.'
                     : 'La regla o el estado de destino ya no están disponibles.',
            });
            return;
         }
         onChange({ ...machine, transitions: result.transitions });
         onSelect(result.transferredIds);
      }
      cancelDestinationPick();
   }
   function remove(ids: string[]) {
      const removed = new Set(ids);
      const next = {
         ...machine,
         states: machine.states.filter((state) => !removed.has(state.id)),
         transitions: machine.transitions.filter(
            (transition) =>
               !removed.has(transition.id) &&
               !removed.has(transition.from) &&
               !removed.has(transition.to)
         ),
         notes: machine.notes.filter((note) => !removed.has(note.id)),
      };
      const remaining = new Set(
         [...next.states, ...next.transitions, ...next.notes].map((item) => item.id)
      );
      onChange(next);
      onSelect(selected.filter((id) => remaining.has(id)));
   }
   function straightenTransition(id: string) {
      const current = live.current.machine;
      const selectedTransition = current.transitions.find((transition) => transition.id === id);
      if (!selectedTransition) return;
      const hasControl = current.transitions.some(
         (transition) =>
            transition.from === selectedTransition.from &&
            transition.to === selectedTransition.to &&
            transition.control
      );
      if (!hasControl) return;
      const transitions = current.transitions.map((transition) => {
         if (
            transition.from !== selectedTransition.from ||
            transition.to !== selectedTransition.to ||
            !transition.control
         )
            return transition;
         const straightened = { ...transition };
         delete straightened.control;
         return straightened;
      });
      onChange({ ...current, transitions });
   }
   function choose(id: string, additive: boolean) {
      const next = additive
         ? selected.includes(id)
            ? selected.filter((item) => item !== id)
            : [...selected, id]
         : selected.includes(id)
           ? selected
           : [id];
      onSelect(next);
      return next;
   }
   /**
    * Captures dragging on its original element and focuses the graph.
    * @param event - Pointer event from the element being dragged.
    * @returns No value.
    */
   function capture(event: ReactPointerEvent<SVGElement>): void {
      svg.current?.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
   }
   function startDrag(event: ReactPointerEvent<SVGElement>, mode: Drag['mode'], ids: string[]) {
      capture(event);
      drag.current = {
         mode,
         start: point(event),
         screen: { x: event.clientX, y: event.clientY },
         pan,
         original: machine,
         ids,
         button: event.button,
         moved: false,
         additive: event.shiftKey,
      };
      if (mode === 'pan') setPanning(true);
   }
   /**
    * Starts an interaction with a graph object.
    * @param event - Pointer event from the graph object.
    * @param id - Identifier of the graph object.
    * @param kind - Kind of graph object receiving the event.
    * @returns No value.
    */
   function objectDown(
      event: ReactPointerEvent<SVGElement>,
      id: string,
      kind: 'state' | 'transition' | 'note'
   ) {
      event.stopPropagation();
      if (destinationPick && event.button === 0) return;
      if (panOnly && event.button === 0) {
         startDrag(event, 'pan', []);
         return;
      }
      if (event.button === 2) {
         suppressContext.current = false;
         startDrag(event, 'pan', [id]);
         return;
      }
      if (event.button === 1 || space.current || event.altKey) {
         startDrag(event, 'pan', []);
         return;
      }
      if (event.button !== 0) return;
      if (readOnly) {
         choose(id, event.shiftKey || event.ctrlKey || event.metaKey);
         return;
      }
      if (tool === 'delete') {
         remove([id]);
         return;
      }
      if (tool === 'transition' && kind === 'state') {
         capture(event);
         if (transitionFrom) {
            onCreateTransition(transitionFrom, id);
            setTransitionFrom(null);
         } else {
            setEditor(null);
            setTransitionFrom(id);
            setPreview(point(event));
            onSelect([id]);
            startDrag(event, 'connect', [id]);
         }
         return;
      }
      const ids = choose(id, event.shiftKey);
      if (tool === 'select' || kind === 'transition')
         startDrag(
            event,
            kind === 'transition' ? 'control' : 'move',
            kind === 'transition' ? [id] : ids
         );
   }
   /**
    * Adds a named state at the requested graph position.
    * @param location - Position in graph coordinates.
    * @returns No value.
    */
   function createState(location: Point): void {
      if (readOnly) return;
      let index = 0;
      while (machine.states.some((state) => state.name === `q${index}`)) index++;
      const state: State = {
         id: nextStateId(machine),
         name: `q${index}`,
         label: '',
         ...location,
         initial: false,
         final: false,
      };
      onChange({ ...machine, states: [...machine.states, state] });
      onSelect([state.id]);
   }
   /**
    * Creates a state when double-click creation is enabled on the empty canvas.
    * @param event - Double-click event from the graph canvas.
    * @returns No value.
    */
   function backgroundDoubleClick(event: ReactMouseEvent<SVGSVGElement>): void {
      if (
         readOnly ||
         destinationPick ||
         !createStatesOnDoubleClick ||
         tool !== 'select' ||
         event.button !== 0
      )
         return;
      if (
         event.target !== svg.current &&
         !(event.target instanceof SVGRectElement && event.target.dataset.background)
      )
         return;
      createState(point(event));
   }
   /**
    * Starts the selected canvas interaction.
    * @param event - Pointer event from the empty graph canvas.
    * @returns No value.
    */
   function backgroundDown(event: ReactPointerEvent<SVGSVGElement>): void {
      if (destinationPick && event.button === 0) return;
      if (event.button === 2) {
         suppressContext.current = false;
         setEditor(null);
         startDrag(event, 'pan', []);
         return;
      }
      if (
         event.button === 1 ||
         space.current ||
         event.altKey ||
         (tool === 'select' && !event.shiftKey)
      ) {
         startDrag(event, 'pan', []);
         return;
      }
      if (event.button !== 0) return;
      const location = point(event);
      if (tool === 'state') {
         createState(location);
      } else if (tool === 'note') {
         const note = {
            id: crypto.randomUUID(),
            text: 'Nota',
            x: location.x,
            y: location.y,
         };
         onChange({ ...machine, notes: [...machine.notes, note] });
         onSelect([note.id]);
         onNotePlaced?.();
         onEditNote(note.id);
      } else if (tool === 'transition') setTransitionFrom(null);
      else if (tool === 'select') {
         startDrag(event, 'box', []);
         setBox({ start: location, end: location });
      }
   }
   /**
    * Updates the active drag or destination preview.
    * @param event - Pointer movement over the diagram.
    * @returns No value.
    */
   function pointerMove(event: ReactPointerEvent<SVGSVGElement>) {
      const current = drag.current;
      if (!current) {
         if (destinationPick && event.pointerType !== 'touch') setPreview(point(event));
         return;
      }
      const location = point(event);
      if (
         !current.moved &&
         Math.hypot(event.clientX - current.screen.x, event.clientY - current.screen.y) < 3
      )
         return;
      current.moved = true;
      current.current = location;
      if (current.mode === 'pan') {
         setPan({
            x: current.pan.x + event.clientX - current.screen.x,
            y: current.pan.y + event.clientY - current.screen.y,
         });
         return;
      }
      if (current.mode === 'connect') {
         setPreview(location);
         return;
      }
      if (current.mode === 'box') {
         setBox({ start: current.start, end: location });
         return;
      }
      const dx = location.x - current.start.x;
      const dy = location.y - current.start.y;
      if (current.mode === 'control') {
         const original = current.original.transitions.find(
            (transition) => transition.id === current.ids[0]
         );
         if (!original) return;
         const from = current.original.states.find((state) => state.id === original.from);
         const to = current.original.states.find((state) => state.id === original.to);
         if (!from || !to) return;
         const control = edgeGeometry(
            from,
            to,
            current.original.transitions.some(
               (transition) => transition.from === to.id && transition.to === from.id
            ),
            original,
            stateRadius,
            labelScale
         ).control;
         const pair = current.original.transitions
            .filter(
               (transition) => transition.from === original.from && transition.to === original.to
            )
            .map((transition) => transition.id);
         onChange(
            {
               ...current.original,
               transitions: current.original.transitions.map((transition) =>
                  pair.includes(transition.id)
                     ? {
                          ...transition,
                          control: { x: control.x + dx, y: control.y + dy },
                       }
                     : transition
               ),
            },
            false
         );
      } else {
         onChange(
            {
               ...current.original,
               states: current.original.states.map((state) =>
                  current.ids.includes(state.id)
                     ? { ...state, x: state.x + dx, y: state.y + dy }
                     : state
               ),
               notes: current.original.notes.map((note) =>
                  current.ids.includes(note.id) ? { ...note, x: note.x + dx, y: note.y + dy } : note
               ),
               transitions: current.original.transitions.map((transition) => {
                  const control = (transition as Transition & { control?: Point }).control;
                  return control &&
                     current.ids.includes(transition.from) &&
                     current.ids.includes(transition.to)
                     ? {
                          ...transition,
                          control: { x: control.x + dx, y: control.y + dy },
                       }
                     : transition;
               }),
            },
            false
         );
      }
   }
   /**
    * Finishes a graph interaction and commits completed edits.
    * @param event - Pointer release or cancellation from the captured element.
    * @returns No value.
    */
   function pointerUp(event: ReactPointerEvent<SVGSVGElement>): void {
      const current = drag.current;
      if (!current) return;
      drag.current = null;
      setPanning(space.current);
      setBox(null);
      if (event.target instanceof Element && event.target.hasPointerCapture(event.pointerId))
         event.target.releasePointerCapture(event.pointerId);
      if (current.button === 2) {
         suppressContext.current = current.moved;
         if (!current.moved && current.ids[0]) {
            const id = current.ids[0];
            if (machine.states.some((s) => s.id === id)) onEditState(id);
            else if (machine.transitions.some((t) => t.id === id)) onEditTransition(id);
            else onEditNote(id);
         }
         return;
      }
      if (current.mode === 'connect') {
         if (current.moved) {
            const at = point(event);
            const target = machine.states.find(
               (s) => Math.hypot(s.x - at.x, s.y - at.y) <= stateRadius + 12 / zoom
            );
            if (target) onCreateTransition(current.ids[0], target.id);
            setTransitionFrom(null);
         }
         setPreview(null);
         return;
      }
      if (current.mode === 'control' && !current.moved) {
         onEditTransition(current.ids[0]);
         return;
      }
      if (current.mode === 'box') {
         const end = current.current ?? current.start;
         const inside = (item: Point) =>
            item.x >= Math.min(current.start.x, end.x) &&
            item.x <= Math.max(current.start.x, end.x) &&
            item.y >= Math.min(current.start.y, end.y) &&
            item.y <= Math.max(current.start.y, end.y);
         const ids = [...machine.states, ...machine.notes].filter(inside).map((item) => item.id);
         onSelect(current.additive ? [...new Set([...selected, ...ids])] : ids);
      } else if (current.mode === 'pan' && !current.moved && event.button === 0 && !space.current)
         onSelect([]);
      else if (current.moved && current.mode !== 'pan') onChange(live.current.machine, true);
   }
   /**
    * Handles diagram shortcuts outside destination selection.
    * @param event - Key pressed while the diagram has focus.
    * @returns No value.
    */
   function keyboard(event: ReactKeyboardEvent<SVGSVGElement>) {
      if (destinationPick) {
         if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            event.stopPropagation();
         }
         return;
      }
      if (event.code === 'Space') {
         event.preventDefault();
         space.current = true;
         setPanning(true);
      }
      if (event.key === 'Escape') {
         setTransitionFrom(null);
         onSelect([]);
      }
      if (!readOnly && (event.key === 'Delete' || event.key === 'Backspace') && selected.length) {
         event.preventDefault();
         event.stopPropagation();
         remove(selected);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
         event.preventDefault();
         event.stopPropagation();
         onSelect([...machine.states, ...machine.notes].map((item) => item.id));
      }
   }
   function objectKeyboard(
      event: ReactKeyboardEvent<SVGGElement>,
      id: string,
      edit: (id: string) => void
   ) {
      if (event.key === 'Enter') {
         event.stopPropagation();
         edit(id);
      }
      if (event.key === ' ' && !event.ctrlKey) {
         event.preventDefault();
         event.stopPropagation();
         choose(id, event.shiftKey);
      }
   }

   return (
      <div
         ref={container}
         className={`graph-editor graph-tool-${tool}${destinationPick ? ' is-picking-destination' : ''}${panning ? ' is-panning' : ''}${followCamera ? ' is-following' : ''}`}
         onKeyDown={(event) => {
            if (!destinationPick || event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            cancelDestinationPick();
         }}
      >
         <svg
            ref={svg}
            className="graph-canvas"
            aria-describedby={destinationPick ? `${markerId}-destination-status` : undefined}
            role="application"
            aria-label={
               readOnly
                  ? shortcutLabel(
                       panOnly
                          ? 'Vista del diagrama. Arrastra para desplazar; usa Ctrl y rueda para cambiar el zoom.'
                          : `Vista de ${machineTitle(machine).toLowerCase()}. Selecciona estados con Ctrl o Mayús; arrastra el fondo para desplazar.`
                    )
                  : `Editor de ${machineTitle(machine).toLowerCase()}. Arrastra el fondo para desplazar; Mayús y arrastrar para seleccionar. Pulsa Intro sobre un elemento para editarlo.`
            }
            tabIndex={0}
            onPointerDown={backgroundDown}
            onPointerMove={pointerMove}
            onPointerLeave={destinationPick ? () => setPreview(null) : undefined}
            onPointerUp={pointerUp}
            onPointerCancel={pointerUp}
            onKeyDown={keyboard}
            onContextMenu={(event) => event.preventDefault()}
            onDoubleClick={backgroundDoubleClick}
         >
            <defs>
               <pattern
                  id={`${markerId}-dots`}
                  width={24 * zoom}
                  height={24 * zoom}
                  patternUnits="userSpaceOnUse"
                  x={pan.x}
                  y={pan.y}
               >
                  <circle className="canvas-dot" cx={1} cy={1} r={0.8} />
               </pattern>
               <marker
                  id={`${markerId}-arrow`}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
               >
                  <path d="M 0 0 L 10 5 L 0 10 z" className="graph-arrow" />
               </marker>
               <marker
                  id={`${markerId}-initial-arrow`}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
               >
                  <path d="M 0 0 L 10 5 L 0 10 z" className="graph-arrow-initial" />
               </marker>
               <marker
                  id={`${markerId}-active-arrow`}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
               >
                  <path d="M 0 0 L 10 5 L 0 10 z" className="graph-arrow-active" />
               </marker>
            </defs>
            <rect
               data-background="true"
               width="100%"
               height="100%"
               fill={`url(#${markerId}-dots)`}
            />
            <g className="graph-content" transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
               {grouped.map((group) => {
                  const first = group[0];
                  const from = machine.states.find((state) => state.id === first.from);
                  const to = machine.states.find((state) => state.id === first.to);
                  if (!from || !to) return null;
                  const geometry = edgeGeometry(
                     from,
                     to,
                     machine.transitions.some(
                        (transition) => transition.from === to.id && transition.to === from.id
                     ),
                     first,
                     stateRadius,
                     labelScale
                  );
                  const isSelected = group.some((transition) => selected.includes(transition.id));
                  const labels = group.map((transition) =>
                     transitionText(transition, machineKind(machine) === 'fa', emptySymbol)
                  );
                  const labelWidths = labels.map((label) =>
                     transitionLabelWidth(label, textLayout.scale)
                  );
                  const labelPositions = geometry.curve
                     ? layoutTransitionLabels({
                          center: geometry.label,
                          curve: geometry.curve,
                          alignment: textLayout.alignment,
                          count: group.length,
                          lineHeight: textLayout.transitionLineHeight * labelScale,
                          rowHeight: textLayout.transitionRowHeight * labelScale,
                          edgeGap: textLayout.edgeGap * labelScale,
                          width: Math.max(...labelWidths) * labelScale,
                       })
                     : group.map((_, index) => ({
                          x: geometry.label.x,
                          y:
                             geometry.label.y +
                             (index - (group.length - 1) / 2) *
                                textLayout.transitionRowHeight *
                                labelScale,
                          angle: 0,
                       }));
                  const isActive = group.some((transition) => activeTransition === transition.id);
                  const isFollowed = group.some((transition) =>
                     followedTransitions.includes(transition.id)
                  );
                  return (
                     <g
                        key={first.id}
                        className={`graph-edge${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}${isFollowed ? ' is-followed' : ''}`}
                     >
                        <path
                           d={geometry.path}
                           className="edge-hit"
                           onPointerDown={(event) => objectDown(event, first.id, 'transition')}
                           onDoubleClick={(event) => {
                              event.stopPropagation();
                              onEditTransition(first.id);
                           }}
                        />
                        <path
                           d={geometry.path}
                           className="edge-line"
                           markerEnd={`url(#${markerId}-${isActive || isSelected || isFollowed ? 'active-arrow' : 'arrow'})`}
                        />
                        {isSelected && (
                           <circle
                              cx={geometry.control.x}
                              cy={geometry.control.y}
                              r={5}
                              className="edge-control"
                              onPointerDown={(event) => objectDown(event, first.id, 'transition')}
                           />
                        )}
                        {group.map((transition, index) => {
                           const position = labelPositions[index];
                           const label = labels[index];
                           const labelWidth = labelWidths[index];
                           return (
                              <g
                                 key={transition.id}
                                 className={`edge-label${selected.includes(transition.id) ? ' is-selected' : ''}${activeTransition === transition.id ? ' is-active' : ''}`}
                                 role="button"
                                 tabIndex={destinationPick ? -1 : 0}
                                 aria-label={`Transición de ${from.name} a ${to.name}: ${label}. Intro para editar.`}
                                 onKeyDown={(event) =>
                                    objectKeyboard(event, transition.id, onEditTransition)
                                 }
                                 onPointerDown={(event) =>
                                    objectDown(event, transition.id, 'transition')
                                 }
                                 onDoubleClick={(event) => {
                                    event.stopPropagation();
                                    onEditTransition(transition.id);
                                 }}
                                 onContextMenu={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    if (!drag.current && !suppressContext.current)
                                       onEditTransition(transition.id);
                                 }}
                              >
                                 <g
                                    transform={`translate(${position.x} ${position.y}) rotate(${position.angle}) scale(${labelScale})`}
                                 >
                                    <rect
                                       x={-labelWidth / 2}
                                       y={-textLayout.transitionLineHeight / 2}
                                       width={labelWidth}
                                       height={textLayout.transitionLineHeight}
                                       rx={5}
                                    />
                                    <text
                                       x={0}
                                       y={0}
                                       textAnchor="middle"
                                       dominantBaseline="central"
                                    >
                                       {label}
                                    </text>
                                    <line
                                       className="edge-label-underline"
                                       x1={-label.length * 3.7 * textLayout.scale}
                                       x2={label.length * 3.7 * textLayout.scale}
                                       y1={7 * textLayout.scale}
                                       y2={7 * textLayout.scale}
                                    />
                                 </g>
                              </g>
                           );
                        })}
                     </g>
                  );
               })}
               {connectionFrom &&
                  preview &&
                  (() => {
                     const from = machine.states.find((s) => s.id === connectionFrom);
                     if (!from) return null;
                     const target = machine.states.find(
                        (state) =>
                           Math.hypot(state.x - preview.x, state.y - preview.y) <=
                           stateRadius + 12 / zoom
                     );
                     return (
                        <path
                           className="connection-preview"
                           d={connectionPreviewPath(from, preview, target, stateRadius, labelScale)}
                           markerEnd={`url(#${markerId}-active-arrow)`}
                        />
                     );
                  })()}
               {machine.notes.map((note) => {
                  const characterWidth = noteLayout.fontSize * 0.6;
                  const columns = Math.max(
                     1,
                     Math.floor((noteLayout.maxWidth - noteLayout.padding * 2) / characterWidth)
                  );
                  const lines = wrapNote(note.text, columns);
                  const width = Math.min(
                     noteLayout.maxWidth,
                     Math.max(
                        noteLayout.padding * 6,
                        ...lines.map(
                           (line) => line.length * characterWidth + noteLayout.padding * 2
                        )
                     )
                  );
                  return (
                     <g
                        key={note.id}
                        transform={`translate(${note.x} ${note.y}) scale(${labelScale})`}
                        className={`graph-note${selected.includes(note.id) ? ' is-selected' : ''}`}
                        role="button"
                        tabIndex={destinationPick ? -1 : 0}
                        aria-label={`Nota: ${note.text}. Intro para editar.`}
                        onPointerDown={(event) => objectDown(event, note.id, 'note')}
                        onDoubleClick={(event) => {
                           event.stopPropagation();
                           if (!destinationPick) onEditNote(note.id);
                        }}
                        onContextMenu={(event) => {
                           event.preventDefault();
                           event.stopPropagation();
                           if (!destinationPick) onEditNote(note.id);
                        }}
                        onKeyDown={(event) => objectKeyboard(event, note.id, onEditNote)}
                     >
                        <rect
                           x={-noteLayout.padding}
                           y={-noteLayout.fontSize - noteLayout.padding}
                           width={width}
                           height={
                              noteLayout.fontSize +
                              noteLayout.padding * 2 +
                              (lines.length - 1) * noteLayout.lineHeight
                           }
                           rx={noteLayout.radius}
                        />
                        <text>
                           {lines.map((line, index) => (
                              <tspan key={index} x={0} y={index * noteLayout.lineHeight}>
                                 {line || ' '}
                              </tspan>
                           ))}
                        </text>
                     </g>
                  );
               })}
               {machine.states.map((state) => (
                  <g
                     key={state.id}
                     transform={`translate(${state.x} ${state.y})`}
                     className={`graph-state${selected.includes(state.id) ? ' is-selected' : ''}${activeStates.includes(state.id) ? ' is-active' : ''}${highlightStates.includes(state.id) ? ' is-highlighted' : ''}${transitionFrom === state.id ? ' is-transition-source' : ''}${highlightInitialFinalStates && state.initial ? ' is-initial-emphasized' : ''}${highlightInitialFinalStates && state.final ? ' is-final-emphasized' : ''}`}
                     role="button"
                     tabIndex={0}
                     aria-label={`${state.name}${state.initial ? ', inicial' : ''}${state.final ? ', final' : ''}${state.label ? `, ${state.label}` : ''}. ${destinationPick ? 'Intro para elegir como destino.' : 'Intro para editar.'}`}
                     onPointerDown={(event) => objectDown(event, state.id, 'state')}
                     onClick={destinationPick ? () => chooseDestination(state.id) : undefined}
                     onDoubleClick={(event) => {
                        event.stopPropagation();
                        onEditState(state.id);
                     }}
                     onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!destinationPick && !drag.current && !suppressContext.current) {
                           onSelect([state.id]);
                           onEditState(state.id);
                        }
                     }}
                     onKeyDown={(event) => {
                        if (!destinationPick) {
                           objectKeyboard(event, state.id, onEditState);
                           return;
                        }
                        if (event.key === 'Enter' || event.key === ' ') {
                           event.preventDefault();
                           event.stopPropagation();
                           chooseDestination(state.id);
                        }
                     }}
                  >
                     {state.initial && (
                        <path
                           d={`M ${-stateRadius - 39 * labelScale} 0 L ${-stateRadius - 6 * labelScale} 0`}
                           className="initial-arrow"
                           markerEnd={`url(#${markerId}-${activeStates.includes(state.id) || selected.includes(state.id) ? 'active-arrow' : highlightInitialFinalStates ? 'initial-arrow' : 'arrow'})`}
                        />
                     )}
                     <circle r={stateRadius + haloGap * labelScale} className="state-halo" />
                     <circle r={stateRadius} className="state-body" />
                     {state.final && (
                        <circle r={stateRadius - 3 * labelScale} className="state-final" />
                     )}
                     <text
                        className="state-name"
                        transform={`scale(${labelScale})`}
                        textAnchor="middle"
                        dominantBaseline="central"
                     >
                        {state.name}
                     </text>
                     {showLabels && state.label && (
                        <text
                           className="state-label"
                           transform={`translate(0 ${stateRadius + 20 * labelScale}) scale(${labelScale})`}
                           textAnchor="middle"
                        >
                           {state.label}
                        </text>
                     )}
                  </g>
               ))}
               {box && (
                  <rect
                     className="selection-box"
                     x={Math.min(box.start.x, box.end.x)}
                     y={Math.min(box.start.y, box.end.y)}
                     width={Math.abs(box.end.x - box.start.x)}
                     height={Math.abs(box.end.y - box.start.y)}
                  />
               )}
            </g>
         </svg>
         {destinationPick && (
            <div className="graph-destination-prompt">
               <span id={`${markerId}-destination-status`} role="status">
                  {destinationPick.error ??
                     (destinationPick.operation === 'duplicate'
                        ? 'Selecciona el estado donde quieres copiar las reglas.'
                        : 'Selecciona el estado de destino.')}
               </span>
               <Button variant="subtle" onClick={cancelDestinationPick}>
                  Cancelar
               </Button>
            </div>
         )}
         {editor && (
            <Popover
               key={editor.kind + editor.id + editor.from + editor.to}
               title={editor.kind === 'state' ? 'Estado' : 'Transición'}
               x={editor.x}
               y={editor.y}
               className={editor.kind === 'state' ? 'state-popover' : 'transition-popover'}
               draggable={editor.kind === 'transition'}
               blockOutsidePointer={editor.kind === 'transition'}
               suspended={destinationPick !== null}
               onClose={() => {
                  if (editor.kind === 'transition') transitionEditor.current?.requestClose();
                  else setEditor(null);
               }}
            >
               {editor.kind === 'state' ? (
                  <StateProperties
                     state={machine.states.find((s) => s.id === editor.id)!}
                     onChange={(updated) => {
                        const current = live.current.machine;
                        onChange({
                           ...current,
                           states: current.states.map((state) =>
                              state.id === updated.id
                                 ? updated
                                 : updated.initial
                                   ? { ...state, initial: false }
                                   : state
                           ),
                        });
                     }}
                     onDelete={() => {
                        remove([editor.id!]);
                        setEditor(null);
                     }}
                     onClose={() => setEditor(null)}
                  />
               ) : (
                  <TransitionProperties
                     ref={transitionEditor}
                     machine={machine}
                     preferences={preferences}
                     transition={machine.transitions.find((t) => t.id === editor.id)}
                     from={editor.from}
                     to={editor.to}
                     destination={editor.destination}
                     onSave={(updates, repeat) => {
                        const current = live.current.machine;
                        const original = current.transitions.find((item) => item.id === editor.id);
                        const updatedMachine = {
                           ...current,
                           transitions: replaceTransitionRules(current, updates, editor.id),
                        };
                        const editedTransition = editor.id
                           ? (updates.find((transition) => transition.id === editor.id) ?? original)
                           : updates.at(-1);
                        const finiteRuleIds =
                           machineKind(current) === 'fa' && updates.length
                              ? updates.map((rule) => rule.id)
                              : undefined;
                        let selectedRuleIds =
                           finiteRuleIds ?? (editedTransition ? [editedTransition.id] : []);
                        const { destination } = editor;
                        if (destination) {
                           if (!original) return 'La transición ya no está disponible.';
                           const ruleIds = finiteRuleIds ?? destination.ruleIds;
                           const result = transferTransitionRules(
                              updatedMachine,
                              original,
                              destination.stateId,
                              ruleIds,
                              destination.operation
                           );
                           if (result === 'duplicate')
                              return 'Ya existe una regla igual en la transición hacia ese estado.';
                           if (result === 'missing')
                              return 'La regla o el estado de destino ya no están disponibles.';
                           updatedMachine.transitions = result.transitions;
                           selectedRuleIds = result.transferredIds;
                        }
                        onChange(updatedMachine);
                        onSelect(selectedRuleIds);
                        const repeatedTransition = updates[0] ?? original;
                        setEditor(
                           repeat && repeatedTransition
                              ? {
                                   ...editor,
                                   id: undefined,
                                   destination: undefined,
                                   from: repeatedTransition.from,
                                   to: destination?.stateId ?? repeatedTransition.to,
                                }
                              : null
                        );
                     }}
                     onDelete={
                        editor.id
                           ? () => {
                                remove([editor.id!]);
                                setEditor(null);
                             }
                           : undefined
                     }
                     onStraighten={editor.id ? () => straightenTransition(editor.id!) : undefined}
                     onPickDestination={
                        editor.id && machine.states.length > 1
                           ? (ruleIds, operation) =>
                                beginDestinationPick(editor.id!, ruleIds, operation)
                           : undefined
                     }
                     onClose={() => setEditor(null)}
                  />
               )}
            </Popover>
         )}
      </div>
   );
}
export default GraphEditor;
