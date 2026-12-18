import { useEffect, useLayoutEffect, useState, useRef, CSSProperties, Dispatch, SetStateAction } from 'react';
import './TutorialOverlay.css';

// Um das TutorialOverlay zu nutzen, müssen die Steps das folgende Interface nutzen:
export interface Steps {
    headline: React.ReactNode,
    message: React.ReactNode,
    attachToObject?: string | HTMLElement,
    command?: string,
    backCommand?: string,
    waitFor?: number,
    dontHighlightObject?: boolean,
}

// Um das TutorialOverlay zu nutzen, muss der State die folgende Struktur haben:
export interface TutorialState {
    steps: Steps[];
    currentCommand?: string;
    proceedButtonText?: React.ReactNode;
    completeButtonText?: React.ReactNode;
    backButtonText?: React.ReactNode;
    cancelButtonText?: React.ReactNode;
    completeCommand?: string;
    cancelCommand?: string;
    style?: CSSProperties;
}

const defaultTutorialState : TutorialState = {
    steps: [
        // {
        // headline: undefined,
        // message: undefined,
        // attachToObject: undefined,
        // command: undefined,
        // backCommand: undefined,
        // dontHighlightObject: undefined,
        // }
    ],
    currentCommand: undefined,
    proceedButtonText: undefined,
    completeButtonText: undefined,
    backButtonText: undefined,
    cancelButtonText: undefined,
    completeCommand: undefined,
    cancelCommand: undefined,
    style: undefined,
};

// Position der Tutorial-Box in Viewport-Koordinaten (position: fixed)
interface BoxPosition {
    left: number,
    top: number
}

// Rechteck des Elements, an dem die Box hängt (Viewport-Koordinaten)
interface AnchorRect {
    left: number,
    top: number,
    right: number,
    bottom: number,
    width: number,
    height: number
}

interface HighlightElementRec {
    left: number,
    top: number,
    width: number,
    height: number
}

const TIMEOUT_OVERLAY_WAIT_FOR_COMMAND_EXECUTION_MS = 100;
const FALLBACK_REM_PX = 16;

const getRemPx = () : number => parseFloat(getComputedStyle(document.documentElement).fontSize) || FALLBACK_REM_PX;

const resolveAttachElement = (step: Steps | undefined) : HTMLElement | null => {
    const target = step?.attachToObject;
    const element = typeof target === "string" ? document.getElementById(target) : target;
    return element instanceof HTMLElement ? element : null;
};

const toAnchorRect = (r: DOMRect) : AnchorRect => ({
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
});

const clamp = (value: number, min: number, max: number) : number => Math.min(Math.max(value, min), Math.max(min, max));

const overlapArea = (a: AnchorRect, b: AnchorRect) : number => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
};

// Berechnet die Position der Box anhand ihrer TATSÄCHLICHEN Größe (boxWidth/boxHeight).
// Reihenfolge: rechts vom Element, links, unterhalb, oberhalb.
// Ohne Element: zentriert. Das Ergebnis liegt immer innerhalb des Viewports (Abstand = 1rem).
const computeBoxPosition = (
    boxWidth: number,
    boxHeight: number,
    anchor: AnchorRect | null,
    viewportWidth: number,
    viewportHeight: number,
    rem: number
) : BoxPosition => {
    const margin = rem;
    const gap = rem;
    const clampLeft = (left: number) => clamp(left, margin, viewportWidth - margin - boxWidth);
    const clampTop = (top: number) => clamp(top, margin, viewportHeight - margin - boxHeight);

    if (anchor === null) {
        return {
            left: clampLeft((viewportWidth - boxWidth) / 2),
            top: clampTop((viewportHeight - boxHeight) / 2),
        };
    }

    const candidates = [
        // RIGHT
        { fits: anchor.right + gap + boxWidth <= viewportWidth - margin, left: anchor.right + gap, top: anchor.top },
        // LEFT
        { fits: anchor.left - gap - boxWidth >= margin, left: anchor.left - gap - boxWidth, top: anchor.top },
        // BOTTOM
        { fits: anchor.bottom + gap + boxHeight <= viewportHeight - margin, left: anchor.left, top: anchor.bottom + gap },
        // TOP
        { fits: anchor.top - gap - boxHeight >= margin, left: anchor.left, top: anchor.top - gap - boxHeight },
    ].map(c => ({
        fits: c.fits,
        // Achse quer zur Platzierung wird in den Viewport geschoben (z.B. bei RIGHT: top)
        left: clampLeft(c.left),
        top: clampTop(c.top),
    }));

    const firstFit = candidates.find(c => c.fits);
    if (firstFit) {
        return { left: firstFit.left, top: firstFit.top };
    }

    // Nirgends ist genug Platz (z.B. Element füllt fast den ganzen Viewport):
    // Die Variante mit der geringsten Überdeckung des Elements nehmen (bei Gleichstand die Erste).
    let best = candidates[0];
    let bestOverlap = Infinity;
    for (const c of candidates) {
        const overlap = overlapArea({
            left: c.left,
            top: c.top,
            right: c.left + boxWidth,
            bottom: c.top + boxHeight,
            width: boxWidth,
            height: boxHeight,
        }, anchor);
        if (overlap < bestOverlap) {
            best = c;
            bestOverlap = overlap;
        }
    }
    return { left: best.left, top: best.top };
};

// Wobei alle Attribute grundsätzlich optional sind:
// - steps: Ist ein Array, welches alle Schritte des Tutorials im Format {message: string, attachToObject: JSX.Element, dontHighlightObject: boolean} angibt.
//          - headline: Eine fett hinterlegte Überschrift für diesen Schritt (optional)
//          - message: Die in diesem Schritt angezeigte Nachricht
//          - attachToObject: Die HTML-ID des Objekts im Dokument oder ein HTMLElement neben dem die Nachricht angezeigt werden soll (optional, sonst in der Mitte des Bildschirms)
//          - command: Ein String, der an einer Stelle gesetzt und an anderer Stelle ausgelesen werden kann, um z.B. Funktionsaufrufe zu triggern beim BETRETEN des steps (optional)
//          - backCommand: Wie command. Aber gedacht für den Fall, dass AUS diesem Schritt ZURÜCKgegangen wird. Soll also rückgängig machen, was in command passiert ist (optional)
//          - waitFor: Ein int, der angibt wie viele ms nach dem ausführen des Commands /bzw. backCommands) gewartet werden soll, bis zum nächsten Step gewechselt wird (optional, standard 100)
//          - dontHighlightObject: Gibt an, ob die standardmäßige hervoerhebung des Objekts aufgehoben werden soll (also das NICHT visuell in den Vordergrund gezogen wird, vor das Overlay) (optional)
// - currentCommand: Wird bei jedem Schritt aktualisiert, damit von außen auf einen Command reagiert werden kann
// - completeCommand: ist der Command, auf den currentCommand nach Bestätigung des "Abschließen" Buttons auf der letzten Seite gesetzt wird
// - cancelCommand: ist der Command, auf den currentCommand nach Abbruch auf der ersten Seite gesetzt wird ODER beim abbrechen in einem beliebigen Step durch ESC-Taste
// - proceedButtonText: ist der Text der auf dem Fortfahren Button stehen soll (ohne Angabe wird "Weiter" verwendet)
// - completeButtonText: ist der Text der auf dem Abschließenden Button stehen soll (ohne Angabe wird "Abschließen" verwendet)
// - backButtonText: ist der Text der auf dem Zurück Button stehen soll (ohne Angabe wird "Zurück" verwendet)
// - cancelButtonText: ist der Text der auf dem Abbrechen Button stehen soll (ohne Angabe wird "Überspringen" verwendet)
// - style: ist der Style des Tutorial-Overlays (Standardmäßig unverändert)



export function TutorialOverlay({ state, setState }: { state: TutorialState, setState: Dispatch<SetStateAction<TutorialState>> }) : React.ReactElement {

    // Wird verwendet um das Tutorial-Overlay ein- und auszublenden
    const [showTutorial, setShowTutorial] = useState(false);

    // Wird verwendet um die Position der Box zu bestimmen (null = noch nicht gemessen/berechnet => Box ist unsichtbar)
    const [tutorialPos, setTutorialPos] = useState<BoxPosition | null>(null);

    // Rechteck des Elements, neben dem die Box angezeigt wird (null = Mitte des Bildschirms)
    // Unabhängig vom Highlight, damit die Box auch bei dontHighlightObject neben dem Element sitzt
    const [anchorRect, setAnchorRect] = useState<AnchorRect | null>(null);

    const [highlightElementRect, setHighlightElementRect] = useState<HighlightElementRec | null>(null);

    // Wird verwendet um zu tracken bei welchem Schritt des Tutorials der Nutzer ist
    const [tutorialStep, setTutorialStep] = useState(0);

    // Wird verwendet um die tatsächliche Größe der TutorialBox zu messen
    const tutorialBoxRef = useRef<HTMLDivElement>(null);

    const proceedButtonRef = useRef<HTMLButtonElement>(null);

    // Wird bei Fenstergrößenänderung hochgezählt, um die Position neu zu berechnen
    const [resizeTick, setResizeTick] = useState(0);

    // Sobald der State von außen aktualisiert wird triggert diese Funktion
    // Die setzt showTutorial auf true
    useEffect(() => {
        setTutorialStep(0);
        setHighlightElementRect(null);
        setAnchorRect(null);
        if (state?.steps !== undefined && state.steps.length > 0) {
            const attachElement = resolveAttachElement(state.steps[0]);

            if(attachElement !== null) {
                showTutorialAtElement(attachElement, state.steps[0].dontHighlightObject ?? false);
            }
            else {
                setShowTutorial(true);
            }
            setTimeout(() => { proceedButtonRef.current?.focus(); }, 500);
        }
        else {
            setShowTutorial(false);
        }
    }, [state?.steps]);

    useEffect(() => {
        if (showTutorial) {
            document.body.style.overflow = "hidden";
        }

        return () => {
            document.body.style.overflow = "";
        };
    }, [showTutorial]);

    // Positioniert die Box anhand ihrer tatsächlichen Größe. Läuft nach dem Rendern, aber VOR dem Zeichnen (kein Flackern).
    // Wird erneut ausgeführt wenn sich Schritt/Element/Fenstergröße ändern oder die Box ihre Größe ändert (z.B. anderer Text).
    useLayoutEffect(() => {
        const box = tutorialBoxRef.current;
        if (!showTutorial || !box) return;

        const reposition = () => {
            // Natürliche Größe messen: kurz nach (0,0) setzen, damit die Breite nicht durch den
            // Platz bis zum Viewport-Rand (shrink-to-fit bei position: fixed) verfälscht wird.
            const prevLeft = box.style.left;
            const prevTop = box.style.top;
            box.style.left = "0px";
            box.style.top = "0px";
            const { width, height } = box.getBoundingClientRect();
            box.style.left = prevLeft;
            box.style.top = prevTop;

            const next = computeBoxPosition(
                width,
                height,
                anchorRect,
                document.documentElement.clientWidth,
                document.documentElement.clientHeight,
                getRemPx()
            );
            setTutorialPos(prev => prev !== null && prev.left === next.left && prev.top === next.top ? prev : next);
        };

        reposition();

        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(reposition);
        observer.observe(box);
        return () => observer.disconnect();
    }, [showTutorial, anchorRect, tutorialStep, resizeTick, state?.steps]);

    // Bei Größenänderung des Fensters Element-Rechteck und Highlight neu bestimmen
    useEffect(() => {
        if (!showTutorial) return;

        const onResize = () => {
            const step = state?.steps?.[tutorialStep];
            const element = resolveAttachElement(step);
            if (element !== null) {
                const rect = element.getBoundingClientRect();
                setAnchorRect(toAnchorRect(rect));
                if (!step?.dontHighlightObject) {
                    setHighlightElementRect({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
                }
            }
            setResizeTick(t => t + 1);
        };

        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [showTutorial, tutorialStep, state?.steps]);


    const showTutorialAtElement = (e : HTMLElement, dontHighlightElement : boolean) => {
        var rect = e.getBoundingClientRect();

        const viewportHeight = window.innerHeight;
        // Element ist höher als der sichtbare Bereich
        if (rect.height > viewportHeight) {
            e.scrollIntoView({behavior: "instant", block: "start"});
            // Etwas nach unten scrollen, damit das Element nicht direkt am oberen Rand klebt
            window.scrollBy({top: -viewportHeight * 0.3, behavior: "instant"});
        } else {
            e.scrollIntoView({behavior: "instant", block: "center"});
        }

        rect = e.getBoundingClientRect();

        // Die eigentliche Position der Box wird im useLayoutEffect anhand der gemessenen Boxgröße berechnet
        setAnchorRect(toAnchorRect(rect));

        if(!dontHighlightElement) {
            setHighlightElementRect({
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height
            });
        }
        else {
            setHighlightElementRect(null);
        }

        setShowTutorial(true);
    };

    return showTutorial ?
        <div className={"overlay-essentials-tutorial-overlay" + (highlightElementRect === null ? " overlay-essentials-darken" : "")}>
            <div
                className="overlay-essentials-tutorial-highlight-hole"
                style={highlightElementRect === null
                    ? {
                        display: "none"
                    } : {
                        left: `${highlightElementRect?.left ?? 0}px`,
                        top: `${highlightElementRect?.top ?? 0}px`,
                        width: `${highlightElementRect?.width ?? 0}px`,
                        height: `${highlightElementRect?.height ?? 0}px`,
                    }}
            />
            <div className="overlay-essentials-tutorial-box" id="overlay-essentials-tutorial-box" style={{
                    left: tutorialPos?.left ?? 0,
                    top: tutorialPos?.top ?? 0,
                    // Bis die Position berechnet wurde unsichtbar
                    visibility: tutorialPos === null ? "hidden" : undefined,
                    ...(state?.style != null ? state.style : {})
                    }}
                ref={tutorialBoxRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={state?.steps[tutorialStep]?.headline != null ? "overlay-essentials-tutorial-headline" : undefined}
                aria-label={state?.steps[tutorialStep]?.headline != null ? undefined : "Tutorial"}
                aria-describedby="overlay-essentials-tutorial-message"
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        const nextCommand = state.cancelCommand ?? null;
                        setState((prev: TutorialState) => ({...prev, currentCommand: nextCommand ?? undefined}));
                    }
                }}>
                <div id="overlay-essentials-tutorial-headline" className="overlay-essentials-tutorial-headline"><strong>{state?.steps[tutorialStep]?.headline ?? ""} {tutorialStep + 1}/{state.steps.length}</strong></div>
                <div id="overlay-essentials-tutorial-message" className="overlay-essentials-tutorial-message">{state?.steps[tutorialStep]?.message ?? ""}</div>
                <div className="overlay-essentials-tutorial-buttons">
                    <button
                        onClick={() => {
                            if(tutorialStep > 0) {
                                const nextCommand = state.steps[tutorialStep]?.backCommand ?? null;
                                setState((prev: TutorialState) => ({...prev, currentCommand: nextCommand ?? undefined}));
                                setTimeout(() => {
                                    const attachElement = resolveAttachElement(state?.steps[tutorialStep - 1]);

                                    if(attachElement !== null) {
                                        showTutorialAtElement(attachElement, state.steps[tutorialStep - 1].dontHighlightObject ?? false);
                                    }
                                    else {
                                        setAnchorRect(null);
                                        setHighlightElementRect(null);
                                    }
                                    setTutorialStep(prev => prev - 1);
                                }, nextCommand != null ? (state?.steps[tutorialStep - 1].waitFor ?? TIMEOUT_OVERLAY_WAIT_FOR_COMMAND_EXECUTION_MS) : 0);
                            }
                            else {
                                const nextCommand = state.cancelCommand ?? null;
                                setState((prev: TutorialState) => ({...prev, currentCommand: nextCommand ?? undefined, steps: []}));
                            }
                        }}
                        type="button"
                        className={"px-4 py-2 bg-gray-300 rounded " + (tutorialStep > 0 ? "overlay-essentials-back-button" : "overlay-essentials-cancel-button")}>
                        {tutorialStep > 0 ? (state?.backButtonText ?? "Zurück") : (state?.cancelButtonText ?? "Überspringen")}
                    </button>
                    <button onClick={() => {
                            if(tutorialStep + 1 < state.steps.length) {
                                const nextCommand = state.steps[tutorialStep + 1]?.command ?? null;
                                setState((prev: TutorialState) => ({...prev, currentCommand: nextCommand ?? undefined}));
                                setTimeout(() => {
                                    const attachElement = resolveAttachElement(state?.steps[tutorialStep + 1]);

                                    if(attachElement !== null) {
                                        showTutorialAtElement(attachElement, state.steps[tutorialStep + 1].dontHighlightObject ?? false);
                                    }
                                    else {
                                        setAnchorRect(null);
                                        setHighlightElementRect(null);
                                    }
                                    setTutorialStep(prev => prev + 1);
                                }, nextCommand != null ? state?.steps[tutorialStep + 1].waitFor ?? TIMEOUT_OVERLAY_WAIT_FOR_COMMAND_EXECUTION_MS : 0);
                            }
                            else {
                                const nextCommand = state.completeCommand ?? null;
                                setState((prev: TutorialState) => ({...prev, currentCommand: nextCommand ?? undefined, steps: []}));
                            }
                        }}
                        ref={proceedButtonRef}
                        type="button"
                        className={"px-4 py-2 bg-blue-600 text-white rounded " + (tutorialStep > 0 ? "overlay-essentials-proceed-button" : "overlay-essentials-complete-button")}>
                        {tutorialStep < state.steps.length - 1 ? (state?.proceedButtonText ?? "Weiter") : (state?.completeButtonText ?? "Abschließen")}
                    </button>
                </div>
            </div>
        </div> : <></>;
}