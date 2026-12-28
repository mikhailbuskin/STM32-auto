function createSearchArea(map) {
    const draw = document.getElementById('draw-area');
    const clear = document.getElementById('clear-area');
    const tools = document.getElementById('area-tools');
    const hint = document.getElementById('area-hint');
    const undo = document.getElementById('undo-point');
    const cancel = document.getElementById('cancel-area');
    const finish = document.getElementById('finish-area');
    const color = '#155ed4';
    const prompts = ['Select at least 3 points', 'Select 2 more points', 'Select 1 more point'];
    const corners = [];
    let area = null;
    let draft = null;
    let restoreDoubleClickZoom;

    function updateControls() {
        const drawing = Boolean(draft);
        draw.hidden = drawing;
        tools.hidden = !drawing;
        clear.hidden = !area || drawing;
        document.getElementById('area-label').textContent = area ? 'Redraw area' : 'Draw search area';
        map.getContainer().toggleAttribute('data-drawing', drawing);
    }

    function updateDraft() {
        const points = corners.map(corner => corner.getLatLng());
        draft.setLatLngs(points);
        const count = points.length;
        undo.disabled = count === 0;
        // Validate at a fixed scale so zooming out doesn't collapse nearby corners.
        const zoom = map.getMaxZoom();
        const problem = prompts[count] || boundaryProblem(points.map(p => map.project(p, zoom).round()));
        finish.disabled = Boolean(problem);
        hint.textContent = problem || count + ' points · Select first to close';
    }

    function addPoint(latlng) {
        // Give the first corner a larger target for touch, without adding a duplicate vertex.
        const point = map.latLngToLayerPoint(latlng);
        const near = corners.findIndex(corner =>
            map.latLngToLayerPoint(corner.getLatLng()).distanceTo(point) <= 10);
        if (near === 0) return finishArea();
        if (near !== -1) return;

        const first = corners.length === 0;
        corners.push(L.circleMarker(latlng, {
            radius: first ? 7 : 5, weight: 3, interactive: false,
            color: first ? 'white' : color, fillColor: first ? color : 'white', fillOpacity: 1
        }).addTo(map));
        updateDraft();
    }

    draw.onclick = () => {
        // Keep the last boundary available if the user cancels a redraw.
        area?.remove();
        draft = L.polygon([], {
            color, weight: 3, fillOpacity: 0.17, dashArray: '7 5', interactive: false
        }).addTo(map);
        restoreDoubleClickZoom = map.doubleClickZoom.enabled();
        map.doubleClickZoom.disable();
        updateControls();
        updateDraft();
    };

    undo.onclick = () => {
        corners.pop().remove();
        updateDraft();
    };

    function endDrawing() {
        for (const corner of corners) corner.remove();
        corners.length = 0;
        draft = null;
        if (restoreDoubleClickZoom) map.doubleClickZoom.enable();
        updateControls();
    }

    function finishArea() {
        if (finish.disabled) return;
        area = draft.setStyle({ dashArray: null });
        endDrawing();
    }
    finish.onclick = finishArea;

    function cancelArea() {
        draft.remove();
        area?.addTo(map);
        endDrawing();
    }
    cancel.onclick = cancelArea;
    document.addEventListener('keydown', event => {
        if (draft && event.key === 'Escape') cancelArea();
    });

    clear.onclick = () => {
        area.remove();
        area = null;
        updateControls();
    };

    return { get drawing() { return Boolean(draft); }, addPoint };
}

// Check the closed outline in projected map coordinates, including the last edge back to the start.
function boundaryProblem(points) {
    function side(a, b, p) {
        return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    }
    const n = points.length;
    if (n === 3 && side(...points) === 0) return 'Add a point off the line';
    for (let i = 0; i < n - 2; i++) {
        const a = points[i], b = points[i + 1];
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue; // Adjacent edges share a corner.
            const c = points[j], d = points[(j + 1) % n];
            if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0 &&
                L.bounds(a, b).intersects(L.bounds(c, d))) {
                return 'Edges cross. Undo a point.';
            }
        }
    }
    return null;
}
