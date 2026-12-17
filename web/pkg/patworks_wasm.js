let wasm;

const cachedTextDecoder = (typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }) : { decode: () => { throw Error('TextDecoder not available') } } );

if (typeof TextDecoder !== 'undefined') { cachedTextDecoder.decode(); };

let cachedUint8ArrayMemory0 = null;

function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const heap = new Array(128).fill(undefined);

heap.push(undefined, null, true, false);

let heap_next = heap.length;

function addHeapObject(obj) {
    if (heap_next === heap.length) heap.push(heap.length + 1);
    const idx = heap_next;
    heap_next = heap[idx];

    heap[idx] = obj;
    return idx;
}

let cachedDataViewMemory0 = null;

function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}
/**
 * Crate version, to check that the page and the module match.
 * @returns {string}
 */
export function version() {
    let deferred1_0;
    let deferred1_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.version(retptr);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        deferred1_0 = r0;
        deferred1_1 = r1;
        return getStringFromWasm0(r0, r1);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred1_0, deferred1_1, 1);
    }
}

let cachedFloat64ArrayMemory0 = null;

function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let WASM_VECTOR_LEN = 0;

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

const cachedTextEncoder = (typeof TextEncoder !== 'undefined' ? new TextEncoder('utf-8') : { encode: () => { throw Error('TextEncoder not available') } } );

const encodeString = (typeof cachedTextEncoder.encodeInto === 'function'
    ? function (arg, view) {
    return cachedTextEncoder.encodeInto(arg, view);
}
    : function (arg, view) {
    const buf = cachedTextEncoder.encode(arg);
    view.set(buf);
    return {
        read: arg.length,
        written: buf.length
    };
});

function passStringToWasm0(arg, malloc, realloc) {

    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }

    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = encodeString(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

let cachedUint32ArrayMemory0 = null;

function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function getObject(idx) { return heap[idx]; }

function dropObject(idx) {
    if (idx < 132) return;
    heap[idx] = heap_next;
    heap_next = idx;
}

function takeObject(idx) {
    const ret = getObject(idx);
    dropObject(idx);
    return ret;
}
/**
 * Pick `count` rows (or groups) of `x` that cover it evenly (`count` a
 * whole number, taken as f64 so that it cannot wrap). `method` is
 * "kennard-stone" or "duplex"; `groups` holds one integer code per row, or
 * is empty for none; `included` lists the candidate rows (0-based), empty
 * for every row, as PATworks' `IncludedRows`.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {number} count
 * @param {string} method
 * @param {Uint32Array} groups
 * @param {Uint32Array} included
 * @param {boolean} scale
 * @returns {SelectionOutput}
 */
export function selectSamples(x, rows, cols, count, method, groups, included, scale) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(method, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(groups, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(included, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        wasm.selectSamples(retptr, ptr0, len0, rows, cols, count, ptr1, len1, ptr2, len2, ptr3, len3, scale);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return SelectionOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}
/**
 * Standard normal variate of every row. Port of `patworks.preprocessing.SNV`.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @returns {Float64Array}
 */
export function snv(x, rows, cols) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        wasm.snv(retptr, ptr0, len0, rows, cols);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 8, 8);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}
/**
 * Fold id (0-based) per row. `method` is "venetian", "contiguous", "loo" or
 * "kfold". Port of `patworks.modelSelection.makeSplits`.
 * Rows (0-based) whose spread is numerically zero, so that SNV is undefined
 * for them; see `snv::flat_rows`. Rows with non-finite values are not listed.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @returns {Uint32Array}
 */
export function flatRows(x, rows, cols) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        wasm.flatRows(retptr, ptr0, len0, rows, cols);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 4, 4);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * @param {number} n
 * @param {string} method
 * @param {number} num_folds
 * @param {number} block_size
 * @param {number} seed
 * @returns {Uint32Array}
 */
export function makeFoldIds(n, method, num_folds, block_size, seed) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(method, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.makeFoldIds(retptr, n, ptr0, len0, num_folds, block_size, seed);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 4, 4);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * The steps of `steps_json` (a JSON list of step objects) with every option
 * resolved, as JSON: what a recipe records. Errors name the step and option.
 * @param {string} steps_json
 * @returns {string}
 */
export function resolveSteps(steps_json) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.resolveSteps(retptr, ptr0, len0);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr2 = r0;
        var len2 = r1;
        if (r3) {
            ptr2 = 0; len2 = 0;
            throw takeObject(r2);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred3_0, deferred3_1, 1);
    }
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}
/**
 * Whether each step of `steps_json` is row-wise (each output row depends
 * on its own input row alone).
 * @param {string} steps_json
 * @returns {Uint8Array}
 */
export function rowwiseSteps(steps_json) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.rowwiseSteps(retptr, ptr0, len0);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayU8FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 1, 1);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Cross-validate the preprocessing chain `steps_json` followed by PLS with
 * 1..`max_components` latent variables. Leading row-wise steps are applied
 * to all rows once; later steps are fitted inside every training fold.
 * @param {string} steps_json
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {Uint32Array} fold_ids
 * @param {number} max_components
 * @param {boolean} scale
 * @returns {CvOutput}
 */
export function crossValidatePipeline(steps_json, x, y, rows, cols, axis, fold_ids, max_components, scale) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        wasm.crossValidatePipeline(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, max_components, scale);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return CvOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Cross-validate the preprocessing chain `steps_json` followed by `model`:
 * "pls" (1..`max_components` latent variables; `fit_intercept` must be
 * true), "pcr" (1..`max_components` principal components) or "mlr" (no
 * components: `max_components` must be 1). As `crossValidatePipeline`, which
 * is this with "pls": the same fold loop, with steps that learn from the
 * data fitted inside every training fold.
 * @param {string} steps_json
 * @param {string} model
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {Uint32Array} fold_ids
 * @param {number} max_components
 * @param {boolean} fit_intercept
 * @param {boolean} scale
 * @returns {CvOutput}
 */
export function crossValidateModel(steps_json, model, x, y, rows, cols, axis, fold_ids, max_components, fit_intercept, scale) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(model, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        wasm.crossValidateModel(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, rows, cols, ptr4, len4, ptr5, len5, max_components, fit_intercept, scale);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return CvOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} time
 * @param {number} block_size
 * @param {string} statistic
 * @param {boolean} relative
 * @param {number} threshold
 * @param {number} consecutive
 * @param {number} max_gap
 * @returns {MbsdOutput}
 */
export function movingBlockSD(x, rows, cols, time, block_size, statistic, relative, threshold, consecutive, max_gap) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(time, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(statistic, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        wasm.movingBlockSD(retptr, ptr0, len0, rows, cols, ptr1, len1, block_size, ptr2, len2, relative, threshold, consecutive, max_gap);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return MbsdOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `[RMSE, R2, bias]` of predictions against reference values. Ports of
 * `patworks.metrics.rmse` and `r2`; bias is `mean(prediction - y)`.
 * @param {Float64Array} y
 * @param {Float64Array} prediction
 * @returns {Float64Array}
 */
export function regressionMetrics(y, prediction) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        wasm.regressionMetrics(retptr, ptr0, len0, ptr1, len1);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v3 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 8, 8);
        return v3;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Every regression metric of `patworks.metrics.evaluate` for one response:
 * `[mse, rmse, mae, r2, sep, slope, syx, bias, sampleCount,
 * positiveWeightCount, totalWeight]`. `weights` holds one nonnegative
 * weight per sample (`SampleWeights`), or is empty for none. With
 * `unchecked` (and no weights) NaN and infinite values are not refused:
 * they propagate into the metrics.
 * @param {Float64Array} y
 * @param {Float64Array} prediction
 * @param {Float64Array} weights
 * @param {boolean} unchecked
 * @returns {Float64Array}
 */
export function regressionScores(y, prediction, weights, unchecked) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        wasm.regressionScores(retptr, ptr0, len0, ptr1, len1, ptr2, len2, unchecked);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v4 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 8, 8);
        return v4;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `patworks.metrics.definition(name)` as JSON: `{"name", "task", "direction"}`.
 * @param {string} name
 * @returns {string}
 */
export function metricDefinition(name) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.metricDefinition(retptr, ptr0, len0);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr2 = r0;
        var len2 = r1;
        if (r3) {
            ptr2 = 0; len2 = 0;
            throw takeObject(r2);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred3_0, deferred3_1, 1);
    }
}

/**
 * `patworks.metrics.regressionStatistics` of `observed` and `predicted`
 * (rows x cols, row-major; NaN marks a missing value). `options_json` is a
 * JSON object with `cohorts`, `batches`, `specimenIds`, `scanIds`,
 * `conditions`, `responseNames` (lists of strings), `numBootstraps`,
 * `confidence` and `seed`. Returns the tables as JSON (NaN as null).
 * @param {Float64Array} observed
 * @param {Float64Array} predicted
 * @param {number} rows
 * @param {number} cols
 * @param {string} options_json
 * @returns {string}
 */
export function regressionStatistics(observed, predicted, rows, cols, options_json) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(observed, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(predicted, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        wasm.regressionStatistics(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr4 = r0;
        var len4 = r1;
        if (r3) {
            ptr4 = 0; len4 = 0;
            throw takeObject(r2);
        }
        deferred5_0 = ptr4;
        deferred5_1 = len4;
        return getStringFromWasm0(ptr4, len4);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred5_0, deferred5_1, 1);
    }
}

/**
 * Cross-validate PLS with 1..`max_components` latent variables; `fold_ids`
 * holds the 0-based fold of every row.
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Uint32Array} fold_ids
 * @param {number} max_components
 * @param {boolean} scale
 * @returns {CvOutput}
 */
export function crossValidatePls(x, y, rows, cols, fold_ids, max_components, scale) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        wasm.crossValidatePls(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, max_components, scale);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return CvOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * scoreEllipse of the rows x cols `scores` (PATworks
 * `patworks.outliers.scoreEllipse`); `components` 1-based; `points`
 * point_rows x point_cols (0 rows: none). Numbers: `[k,
 * limit]`, the k centre values, the k x k covariance, the k radii, then the
 * curve (num_vertices x 2, or the interval [low, high] for one component).
 * Codes: 1 for each point beyond the limit.
 * @param {Float64Array} scores
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} components
 * @param {number} confidence
 * @param {Float64Array} points
 * @param {number} point_rows
 * @param {number} point_cols
 * @param {number} num_vertices
 * @returns {Diagnostics}
 */
export function scoreEllipse(scores, rows, cols, components, confidence, points, point_rows, point_cols, num_vertices) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(points, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        wasm.scoreEllipse(retptr, ptr0, len0, rows, cols, ptr1, len1, confidence, ptr2, len2, point_rows, point_cols, num_vertices);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return Diagnostics.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

const CvOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_cvoutput_free(ptr >>> 0, 1));
/**
 * Cross-validation result. Port of the pooled `plsPathSearch` summary.
 */
export class CvOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(CvOutput.prototype);
        obj.__wbg_ptr = ptr;
        CvOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CvOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_cvoutput_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get maxComponents() {
        const ret = wasm.cvoutput_maxComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Component count (1-based) with the lowest pooled RMSECV.
     * @returns {number}
     */
    get bestNumComponents() {
        const ret = wasm.cvoutput_bestNumComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * A x n out-of-fold predictions, row-major.
     * @returns {Float64Array}
     */
    get outOfFoldPredictions() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cvoutput_outOfFoldPredictions(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get r2cv() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cvoutput_r2cv(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get rmsec() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cvoutput_rmsec(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get rmsecv() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cvoutput_rmsecv(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get biasCv() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cvoutput_biasCv(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * K x A held-out RMSE per fold, row-major.
     * @returns {Float64Array}
     */
    get foldRmse() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cvoutput_foldRmse(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numFolds() {
        const ret = wasm.cvoutput_numFolds(this.__wbg_ptr);
        return ret >>> 0;
    }
}

const DiagnosticsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_diagnostics_free(ptr >>> 0, 1));
/**
 * A packed diagnostics result (layout: see the method that made it).
 */
export class Diagnostics {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Diagnostics.prototype);
        obj.__wbg_ptr = ptr;
        DiagnosticsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DiagnosticsFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_diagnostics_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get text() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.diagnostics_text(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_0(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    get codes() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.diagnostics_codes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get numbers() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.diagnostics_numbers(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const FeatureScoresFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_featurescores_free(ptr >>> 0, 1));
/**
 * Feature scores of a fitted model with the variables kept by a threshold.
 * Port of `patworks.featureSelection.VIPSelector` and `SRSelector`.
 */
export class FeatureScores {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(FeatureScores.prototype);
        obj.__wbg_ptr = ptr;
        FeatureScoresFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        FeatureScoresFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_featurescores_free(ptr, 0);
    }
    /**
     * One score per variable (`FeatureScores`).
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.featurescores_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * 1 where the score is strictly above the threshold (`SupportMask`);
     * a NaN score is never kept.
     * @returns {Uint8Array}
     */
    get support() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.featurescores_support(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const MbsdOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mbsdoutput_free(ptr >>> 0, 1));
/**
 * Moving-block SD of a run of scans. Port of
 * `patworks.monitoring.movingBlockSD`; NaN `threshold` or `maxGap` means
 * none, an empty `time` means scan indices.
 */
export class MbsdOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MbsdOutput.prototype);
        obj.__wbg_ptr = ptr;
        MbsdOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MbsdOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mbsdoutput_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get variableSd() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mbsdoutput_variableSd(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get endPointTime() {
        const ret = wasm.mbsdoutput_endPointTime(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get endPointBlock() {
        const ret = wasm.mbsdoutput_endPointBlock(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Uint8Array}
     */
    get gap() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mbsdoutput_gap(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get last() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mbsdoutput_last(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get time() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mbsdoutput_time(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    get below() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mbsdoutput_below(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get value() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mbsdoutput_value(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * End-point scan (0-based), or -1.
     * @returns {number}
     */
    get endPoint() {
        const ret = wasm.mbsdoutput_endPoint(this.__wbg_ptr);
        return ret;
    }
}

const MbsdStreamFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mbsdstream_free(ptr >>> 0, 1));
/**
 * Incremental moving-block SD: push scans as they arrive.
 */
export class MbsdStream {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MbsdStreamFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mbsdstream_free(ptr, 0);
    }
    /**
     * @param {number} block_size
     * @param {string} statistic
     * @param {boolean} relative
     * @param {number} threshold
     * @param {number} consecutive
     * @param {number} max_gap
     */
    constructor(block_size, statistic, relative, threshold, consecutive, max_gap) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(statistic, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            wasm.mbsdstream_new(retptr, block_size, ptr0, len0, relative, threshold, consecutive, max_gap);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            MbsdStreamFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Add one scan (`time` NaN for none). Returns [block, lastScan, time,
     * value, below, gap, endPointReached] for a completed block, or an empty
     * array while the first block fills.
     * @param {Float64Array} scan
     * @param {number} time
     * @returns {Float64Array}
     */
    push(scan, time) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scan, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.mbsdstream_push(retptr, this.__wbg_ptr, ptr0, len0, time);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * End-point scan (0-based), or -1.
     * @returns {number}
     */
    get endPoint() {
        const ret = wasm.mbsdstream_endPoint(this.__wbg_ptr);
        return ret;
    }
}

const MlrModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mlrmodel_free(ptr >>> 0, 1));
/**
 * Fitted multiple linear regression (least squares, minimum-norm on the
 * numerical rank). Port of `patworks.regression.MLR` (one response).
 */
export class MlrModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MlrModel.prototype);
        obj.__wbg_ptr = ptr;
        MlrModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MlrModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mlrmodel_free(ptr, 0);
    }
    /**
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {boolean} fit_intercept
     * @param {boolean} scale
     * @returns {MlrModel}
     */
    static fit(x, y, rows, cols, fit_intercept, scale) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.mlrmodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, fit_intercept, scale);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return MlrModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Coefficients in original units.
     * @returns {Float64Array}
     */
    get coef() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mlrmodel_coef(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Numerical rank of the centred (scaled) calibration X.
     * @returns {number}
     */
    get rank() {
        const ret = wasm.mlrmodel_rank(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get xMean() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mlrmodel_xMean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.mlrmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get intercept() {
        const ret = wasm.mlrmodel_intercept(this.__wbg_ptr);
        return ret;
    }
    /**
     * regressionInfluence (or, with `detector`, CooksDistance with
     * `threshold`, NaN for 4/N) of the calibration rows `x` (model
     * input) and their responses `y` (rows x q). `components`:
     * counts (empty: all). With `refit`, the deletion refits of the
     * raw rows `raw` through `steps_json` (rows `refit_rows`,
     * 0-based; empty: all). See [`Diagnostics`] for the layout.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {boolean} detector
     * @param {number} threshold
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @param {Float64Array} refit_rows
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.mlrmodel_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const OutlierOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_outlieroutput_free(ptr >>> 0, 1));
/**
 * Outlier statistics of calibration and other rows against a fitted
 * model, with their limits. Port of `patworks.outliers.HotellingT2`,
 * `QResiduals` and `DModX` (the model is fitted on the calibration rows,
 * which are also the detectors' calibration rows).
 */
export class OutlierOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(OutlierOutput.prototype);
        obj.__wbg_ptr = ptr;
        OutlierOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        OutlierOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_outlieroutput_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get dmodxOther() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_dmodxOther(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get q() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_q(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Hotelling T² of the calibration rows.
     * @returns {Float64Array}
     */
    get t2() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_t2(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get dmodx() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_dmodx(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * [T² new-row limit, T² calibration-row limit, Q Jackson-Mudholkar,
     * Q chi-square (Box), Q percentile, DModX limit].
     * @returns {Float64Array}
     */
    get limits() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_limits(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get qOther() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_qOther(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get t2Other() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.outlieroutput_t2Other(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PcaModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_pcamodel_free(ptr >>> 0, 1));
/**
 * Fitted PCA model. Port of `patworks.decomposition.PCA`.
 */
export class PcaModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PcaModel.prototype);
        obj.__wbg_ptr = ptr;
        PcaModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PcaModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_pcamodel_free(ptr, 0);
    }
    /**
     * As `PlsModel.outliers`, for the PCA model.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {number} confidence
     * @returns {OutlierOutput}
     */
    outliers(x, rows, other, other_rows, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcamodel_outliers(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, other_rows, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return OutlierOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A x p principal axes (one loading vector per row), row-major.
     * @returns {Float64Array}
     */
    get components() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcamodel_components(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Hotelling T2 then Q residuals of the samples: `[t2 (rows), q (rows)]`.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    diagnostics(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcamodel_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numComponents() {
        const ret = wasm.pcamodel_numComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get explainedVariance() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcamodel_explainedVariance(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedVarianceRatio() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcamodel_explainedVarianceRatio(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Fit `num_components` principal components to the rows of `x`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @returns {PcaModel}
     */
    static fit(x, rows, cols, num_components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcamodel_fit(retptr, ptr0, len0, rows, cols, num_components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PcaModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get mean() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcamodel_mean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * n x A calibration scores, row-major.
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcamodel_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Scores of new samples, rows x A row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcamodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * latentDiagnostics of the PCA (see `PlsModel.latentDiagnostics`).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} test
     * @param {number} test_rows
     * @param {Float64Array} validation
     * @param {number} validation_rows
     * @param {Float64Array} components
     * @param {number} confidence
     * @returns {Diagnostics}
     */
    latentDiagnostics(x, rows, test, test_rows, validation, validation_rows, components, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.pcamodel_latentDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, test_rows, ptr2, len2, validation_rows, ptr3, len3, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PcrModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_pcrmodel_free(ptr >>> 0, 1));
/**
 * Fitted principal component regression. Port of `patworks.regression.PCR`
 * (one response); components are nested, so any count up to the fitted one
 * can be read from one fit.
 */
export class PcrModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PcrModel.prototype);
        obj.__wbg_ptr = ptr;
        PcrModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PcrModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_pcrmodel_free(ptr, 0);
    }
    /**
     * A x rows predictions, row `a` with `a + 1` components, row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predictAll(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcrmodel_predictAll(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numComponents() {
        const ret = wasm.pcrmodel_numComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get singularValues() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_singularValues(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedVariance() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_explainedVariance(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedVarianceRatio() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_explainedVarianceRatio(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Fit `num_components` principal components of the rows of `x` and
     * regress `y` on their scores. More components than the numerical rank
     * of the centred (scaled) `x` are refused.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {boolean} fit_intercept
     * @param {boolean} scale
     * @returns {PcrModel}
     */
    static fit(x, y, rows, cols, num_components, fit_intercept, scale) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcrmodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, num_components, fit_intercept, scale);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PcrModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Regression coefficients in original units with `components` components.
     * @param {number} components
     * @returns {Float64Array}
     */
    coef(components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_coef(retptr, this.__wbg_ptr, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * n x A calibration scores, row-major.
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Calibration column means (zeros without intercept).
     * @returns {Float64Array}
     */
    get xMean() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_xMean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Predictions of `rows` samples with `components` components.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} components
     * @returns {Float64Array}
     */
    predict(x, rows, components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcrmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Column standard deviations, or ones without scaling.
     * @returns {Float64Array}
     */
    get xScale() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_xScale(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p x A unit loadings, row-major.
     * @returns {Float64Array}
     */
    get loadings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_loadings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As `PlsModel.outliers`, reading the PCR as the PCA of X it regresses
     * on (see `outliers::Latent::Pcr`).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {number} confidence
     * @returns {OutlierOutput}
     */
    outliers(x, rows, other, other_rows, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcrmodel_outliers(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, other_rows, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return OutlierOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Intercept with `components` components:
     * `prediction = x . coef(components) + intercept(components)`.
     * @param {number} components
     * @returns {number}
     */
    intercept(components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_intercept(retptr, this.__wbg_ptr, components);
            var r0 = getDataViewMemory0().getFloat64(retptr + 8 * 0, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            return r0;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Scores of new samples, rows x A row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcrmodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * regressionInfluence (or, with `detector`, CooksDistance with
     * `threshold`, NaN for 4/N) of the calibration rows `x` (model
     * input) and their responses `y` (rows x q). `components`:
     * counts (empty: all). With `refit`, the deletion refits of the
     * raw rows `raw` through `steps_json` (rows `refit_rows`,
     * 0-based; empty: all). See [`Diagnostics`] for the layout.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {boolean} detector
     * @param {number} threshold
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @param {Float64Array} refit_rows
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.pcrmodel_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * latentDiagnostics with the reference rows `x` and the test and
     * validation cohorts (0 rows: none); `components` counts (empty:
     * every valid one).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} test
     * @param {number} test_rows
     * @param {Float64Array} validation
     * @param {number} validation_rows
     * @param {Float64Array} components
     * @param {number} confidence
     * @returns {Diagnostics}
     */
    latentDiagnostics(x, rows, test, test_rows, validation, validation_rows, components, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.pcrmodel_latentDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, test_rows, ptr2, len2, validation_rows, ptr3, len3, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * sampleDiagnostics of the calibration rows `x`, `y` and the
     * other rows `other`, `other_y` (NaN: no reference); `response`
     * 1-based. Refit arguments as in `regressionInfluence`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {Float64Array} other_y
     * @param {number} confidence
     * @param {number} response
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @returns {Diagnostics}
     */
    sampleDiagnostics(x, rows, y, other, other_rows, other_y, confidence, response, refit, steps_json, raw, raw_cols, axis) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.pcrmodel_sampleDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence, response, refit, ptr4, len4, ptr5, len5, raw_cols, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const Pls2ModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_pls2model_free(ptr >>> 0, 1));
/**
 * Fitted PLS of one or more responses (IKPLS algorithm 1 or 2). Port of
 * `patworks.regression.PLS` for q >= 1 responses. Responses cross as a
 * row-major rows x q matrix.
 */
export class Pls2Model {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Pls2Model.prototype);
        obj.__wbg_ptr = ptr;
        Pls2ModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        Pls2ModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_pls2model_free(ptr, 0);
    }
    /**
     * q x A response loadings, row-major.
     * @returns {Float64Array}
     */
    get yLoadings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_yLoadings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedX() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_explainedX(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedY() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_explainedY(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A x rows x q predictions (entry `a` with `a + 1` LVs), flat.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predictAll(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_predictAll(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numResponses() {
        const ret = wasm.pls2model_numResponses(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get numComponents() {
        const ret = wasm.pls2model_numComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Components extracted before the PATworks stopping rule fired.
     * @returns {number}
     */
    get maxStableComponents() {
        const ret = wasm.pls2model_maxStableComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fit `num_components` latent variables of the rows x `responses`
     * matrix `y` on the rows of `x`; `algorithm` is 1 or 2.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} responses
     * @param {number} num_components
     * @param {boolean} scale
     * @param {number} algorithm
     * @returns {Pls2Model}
     */
    static fit(x, y, rows, cols, responses, num_components, scale, algorithm) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.pls2model_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, responses, num_components, scale, algorithm);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Pls2Model.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * q x p coefficients in original units with `components` LVs, row-major.
     * @param {number} components
     * @returns {Float64Array}
     */
    coef(components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_coef(retptr, this.__wbg_ptr, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * n x A calibration X scores, row-major.
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get xMean() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_xMean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get yMean() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_yMean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * rows x q predictions with `components` LVs, row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} components
     * @returns {Float64Array}
     */
    predict(x, rows, components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p x A weights, row-major.
     * @returns {Float64Array}
     */
    get weights() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_weights(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p x A X loadings, row-major.
     * @returns {Float64Array}
     */
    get loadings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_loadings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As `PlsModel.outliers`, for the multi-response model.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {number} confidence
     * @returns {OutlierOutput}
     */
    outliers(x, rows, other, other_rows, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.pls2model_outliers(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, other_rows, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return OutlierOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * 1 or 2.
     * @returns {number}
     */
    get algorithm() {
        const ret = wasm.pls2model_algorithm(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * q intercepts with `components` LVs: `y = x . coef row + intercept`.
     * @param {number} components
     * @returns {Float64Array}
     */
    intercept(components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_intercept(retptr, this.__wbg_ptr, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Scores of new samples, rows x A row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * regressionInfluence (or, with `detector`, CooksDistance with
     * `threshold`, NaN for 4/N) of the calibration rows `x` (model
     * input) and their responses `y` (rows x q). `components`:
     * counts (empty: all). With `refit`, the deletion refits of the
     * raw rows `raw` through `steps_json` (rows `refit_rows`,
     * 0-based; empty: all). See [`Diagnostics`] for the layout.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {boolean} detector
     * @param {number} threshold
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @param {Float64Array} refit_rows
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.pls2model_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * latentDiagnostics with the reference rows `x` and the test and
     * validation cohorts (0 rows: none); `components` counts (empty:
     * every valid one).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} test
     * @param {number} test_rows
     * @param {Float64Array} validation
     * @param {number} validation_rows
     * @param {Float64Array} components
     * @param {number} confidence
     * @returns {Diagnostics}
     */
    latentDiagnostics(x, rows, test, test_rows, validation, validation_rows, components, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.pls2model_latentDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, test_rows, ptr2, len2, validation_rows, ptr3, len3, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * sampleDiagnostics of the calibration rows `x`, `y` and the
     * other rows `other`, `other_y` (NaN: no reference); `response`
     * 1-based. Refit arguments as in `regressionInfluence`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {Float64Array} other_y
     * @param {number} confidence
     * @param {number} response
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @returns {Diagnostics}
     */
    sampleDiagnostics(x, rows, y, other, other_rows, other_y, confidence, response, refit, steps_json, raw, raw_cols, axis) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.pls2model_sampleDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence, response, refit, ptr4, len4, ptr5, len5, raw_cols, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * StudentizedResiduals fitted on the calibration rows `x`, `y`;
     * `other`, `other_y` scored as new samples.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {Float64Array} other_y
     * @param {number} confidence
     * @returns {Diagnostics}
     */
    studentizedResiduals(x, rows, y, other, other_rows, other_y, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.pls2model_studentizedResiduals(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PlsModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_plsmodel_free(ptr >>> 0, 1));
/**
 * Fitted PLS1 model (IKPLS algorithm 1). Port of `patworks.regression.PLS`.
 */
export class PlsModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PlsModel.prototype);
        obj.__wbg_ptr = ptr;
        PlsModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PlsModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_plsmodel_free(ptr, 0);
    }
    /**
     * Selectivity ratio of every variable on the rows `x` (normally the
     * calibration rows the model was fitted on), centred on their own
     * column means when `center`, with the variables above `threshold`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} threshold
     * @param {boolean} center
     * @returns {FeatureScores}
     */
    selectivityRatio(x, rows, threshold, center) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_selectivityRatio(retptr, this.__wbg_ptr, ptr0, len0, rows, threshold, center);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return FeatureScores.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Variable importance in projection of every variable, over all fitted
     * components, with the variables above `threshold` (PATworks default 1).
     * @param {number} threshold
     * @returns {FeatureScores}
     */
    vip(threshold) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_vip(retptr, this.__wbg_ptr, threshold);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return FeatureScores.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Outlier statistics of the calibration rows `x` (those the model was
     * fitted on) and of `other` rows, with limits at `confidence`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {number} confidence
     * @returns {OutlierOutput}
     */
    outliers(x, rows, other, other_rows, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.plsmodel_outliers(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, other_rows, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return OutlierOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * regressionInfluence (or, with `detector`, CooksDistance with
     * `threshold`, NaN for 4/N) of the calibration rows `x` (model
     * input) and their responses `y` (rows x q). `components`:
     * counts (empty: all). With `refit`, the deletion refits of the
     * raw rows `raw` through `steps_json` (rows `refit_rows`,
     * 0-based; empty: all). See [`Diagnostics`] for the layout.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {boolean} detector
     * @param {number} threshold
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @param {Float64Array} refit_rows
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.plsmodel_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * latentDiagnostics with the reference rows `x` and the test and
     * validation cohorts (0 rows: none); `components` counts (empty:
     * every valid one).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} test
     * @param {number} test_rows
     * @param {Float64Array} validation
     * @param {number} validation_rows
     * @param {Float64Array} components
     * @param {number} confidence
     * @returns {Diagnostics}
     */
    latentDiagnostics(x, rows, test, test_rows, validation, validation_rows, components, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.plsmodel_latentDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, test_rows, ptr2, len2, validation_rows, ptr3, len3, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * sampleDiagnostics of the calibration rows `x`, `y` and the
     * other rows `other`, `other_y` (NaN: no reference); `response`
     * 1-based. Refit arguments as in `regressionInfluence`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {Float64Array} other_y
     * @param {number} confidence
     * @param {number} response
     * @param {boolean} refit
     * @param {string} steps_json
     * @param {Float64Array} raw
     * @param {number} raw_cols
     * @param {Float64Array} axis
     * @returns {Diagnostics}
     */
    sampleDiagnostics(x, rows, y, other, other_rows, other_y, confidence, response, refit, steps_json, raw, raw_cols, axis) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len6 = WASM_VECTOR_LEN;
            wasm.plsmodel_sampleDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence, response, refit, ptr4, len4, ptr5, len5, raw_cols, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * StudentizedResiduals fitted on the calibration rows `x`, `y`;
     * `other`, `other_y` scored as new samples.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} other
     * @param {number} other_rows
     * @param {Float64Array} other_y
     * @param {number} confidence
     * @returns {Diagnostics}
     */
    studentizedResiduals(x, rows, y, other, other_rows, other_y, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.plsmodel_studentizedResiduals(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Diagnostics.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedX() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_explainedX(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get explainedY() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_explainedY(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A x rows predictions, row `a` using `a + 1` LVs, row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predictAll(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_predictAll(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numComponents() {
        const ret = wasm.plsmodel_numComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Components extracted before the PATworks stopping rule fired.
     * @returns {number}
     */
    get maxStableComponents() {
        const ret = wasm.plsmodel_maxStableComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fit `num_components` latent variables of `y` on the rows of `x`.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {boolean} scale
     * @returns {PlsModel}
     */
    static fit(x, y, rows, cols, num_components, scale) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.plsmodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, num_components, scale);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PlsModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Regression coefficients in original units using `components` LVs.
     * @param {number} components
     * @returns {Float64Array}
     */
    coef(components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_coef(retptr, this.__wbg_ptr, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * n x A calibration scores, row-major.
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Mean of each predictor in the training rows (the centring learned at fit).
     * @returns {Float64Array}
     */
    get xMean() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_xMean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Predictions of `rows` samples using `components` LVs.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} components
     * @returns {Float64Array}
     */
    predict(x, rows, components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p x A weights, row-major.
     * @returns {Float64Array}
     */
    get weights() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_weights(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p x A loadings, row-major.
     * @returns {Float64Array}
     */
    get loadings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_loadings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Intercept in original units using `components` LVs, so that
     * `prediction = x . coef(components) + intercept(components)`.
     * @param {number} components
     * @returns {number}
     */
    intercept(components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_intercept(retptr, this.__wbg_ptr, components);
            var r0 = getDataViewMemory0().getFloat64(retptr + 8 * 0, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            return r0;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Scores of new samples, rows x A row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PreprocessorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_preprocessor_free(ptr >>> 0, 1));
/**
 * A preprocessing chain fitted on calibration rows. Port of the transformer
 * steps of `patworks.Pipeline`.
 */
export class Preprocessor {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Preprocessor.prototype);
        obj.__wbg_ptr = ptr;
        PreprocessorFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PreprocessorFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_preprocessor_free(ptr, 0);
    }
    /**
     * The calibration rows after the chain (rows x outputColumns).
     * @returns {Float64Array}
     */
    get transformed() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.preprocessor_transformed(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get outputColumns() {
        const ret = wasm.preprocessor_outputColumns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fit the steps of `steps_json` on the rows of `x` (axis: one value per
     * column, or empty for none).
     * @param {string} steps_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @returns {Preprocessor}
     */
    static fit(steps_json, x, rows, cols, axis) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            wasm.preprocessor_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Preprocessor.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The output's axis (empty when no axis was given).
     * @returns {Float64Array}
     */
    get axis() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.preprocessor_axis(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Input columns (0-based) that reach the output, in order.
     * @returns {Uint32Array}
     */
    get kept() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.preprocessor_kept(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Apply the fitted chain to new rows of the calibration width.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.preprocessor_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const SelectionOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_selectionoutput_free(ptr >>> 0, 1));
/**
 * Kennard-Stone or DUPLEX selection. Port of
 * `patworks.modelSelection.selectSamples`; every index is 0-based.
 */
export class SelectionOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SelectionOutput.prototype);
        obj.__wbg_ptr = ptr;
        SelectionOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SelectionOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_selectionoutput_free(ptr, 0);
    }
    /**
     * The label of every eligible unit: its row, or its group code.
     * @returns {Uint32Array}
     */
    get unitLabels() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_unitLabels(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Divisor of each column (ones unless `scale`).
     * @returns {Float64Array}
     */
    get columnScale() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_columnScale(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Eligible rows not selected, ascending (DUPLEX's test set).
     * @returns {Uint32Array}
     */
    get testIndices() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_testIndices(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Selected rows in the order they were picked.
     * @returns {Uint32Array}
     */
    get selectionOrder() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_selectionOrder(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get excludedIndices() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_excludedIndices(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numEligibleUnits() {
        const ret = wasm.selectionoutput_numEligibleUnits(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Picked units (positions among the eligible units) in order.
     * @returns {Uint32Array}
     */
    get unitSelectionOrder() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_unitSelectionOrder(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get distanceStorageBytes() {
        const ret = wasm.selectionoutput_distanceStorageBytes(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Mean of the eligible units, subtracted before the distances.
     * @returns {Float64Array}
     */
    get center() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_center(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Selected rows, ascending.
     * @returns {Uint32Array}
     */
    get indices() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.selectionoutput_indices(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);

            } catch (e) {
                if (module.headers.get('Content-Type') != 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else {
                    throw e;
                }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);

    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };

        } else {
            return instance;
        }
    }
}

function __wbg_get_imports() {
    const imports = {};
    imports.wbg = {};
    imports.wbg.__wbindgen_error_new = function(arg0, arg1) {
        const ret = new Error(getStringFromWasm0(arg0, arg1));
        return addHeapObject(ret);
    };
    imports.wbg.__wbindgen_throw = function(arg0, arg1) {
        throw new Error(getStringFromWasm0(arg0, arg1));
    };

    return imports;
}

function __wbg_init_memory(imports, memory) {

}

function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    __wbg_init.__wbindgen_wasm_module = module;
    cachedDataViewMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;



    return wasm;
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (typeof module !== 'undefined') {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();

    __wbg_init_memory(imports);

    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }

    const instance = new WebAssembly.Instance(module, imports);

    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (typeof module_or_path !== 'undefined') {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (typeof module_or_path === 'undefined') {
        module_or_path = new URL('patworks_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    __wbg_init_memory(imports);

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync };
export default __wbg_init;
