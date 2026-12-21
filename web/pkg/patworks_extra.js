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

let cachedDataViewMemory0 = null;

function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}
/**
 * A hash of the sources this module was built from (build.rs): the start
 * and extras modules of one build carry the same id.
 * @returns {string}
 */
export function sourceId() {
    let deferred1_0;
    let deferred1_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.sourceId(retptr);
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

/**
 * `patworks.monitoring.variogram` of the columns of `a` (rows x cols);
 * maxLag NaN is floor(N/2); an empty `mass` is equal masses. JSON result.
 * @param {Float64Array} a
 * @param {number} rows
 * @param {number} cols
 * @param {number} max_lag
 * @param {boolean} relative
 * @param {Float64Array} mass
 * @param {number} nugget_lags
 * @param {number} spacing
 * @param {number} num_increments
 * @returns {string}
 */
export function variogram(a, rows, cols, max_lag, relative, mass, nugget_lags, spacing, num_increments) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(a, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(mass, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        wasm.variogram(retptr, ptr0, len0, rows, cols, max_lag, relative, ptr1, len1, nugget_lags, spacing, num_increments);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr3 = r0;
        var len3 = r1;
        if (r3) {
            ptr3 = 0; len3 = 0;
            throw takeObject(r2);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred4_0, deferred4_1, 1);
    }
}

/**
 * `patworks.monitoring.kernelTwoSampleTest`; groups are 0-based specimen
 * codes (empty with `grouped` false); kernelScale NaN is the pooled median.
 * @param {Float64Array} reference
 * @param {number} reference_rows
 * @param {Float64Array} incoming
 * @param {number} incoming_rows
 * @param {number} cols
 * @param {boolean} grouped
 * @param {Uint32Array} reference_groups
 * @param {Uint32Array} new_groups
 * @param {number} num_permutations
 * @param {number} kernel_scale
 * @param {number} seed
 * @param {number} max_kernel_bytes
 * @returns {string}
 */
export function kernelTwoSampleTest(reference, reference_rows, incoming, incoming_rows, cols, grouped, reference_groups, new_groups, num_permutations, kernel_scale, seed, max_kernel_bytes) {
    let deferred6_0;
    let deferred6_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(incoming, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(reference_groups, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(new_groups, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        wasm.kernelTwoSampleTest(retptr, ptr0, len0, reference_rows, ptr1, len1, incoming_rows, cols, grouped, ptr2, len2, ptr3, len3, num_permutations, kernel_scale, seed, max_kernel_bytes);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr5 = r0;
        var len5 = r1;
        if (r3) {
            ptr5 = 0; len5 = 0;
            throw takeObject(r2);
        }
        deferred6_0 = ptr5;
        deferred6_1 = len5;
        return getStringFromWasm0(ptr5, len5);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred6_0, deferred6_1, 1);
    }
}

/**
 * `patworks.detection.fitNetAnalyteSignal`; `blankRows` 0 for no
 * evaluation blanks; components NaN is the background's numerical rank.
 * JSON model (basis as p x K rows).
 * @param {Float64Array} reference
 * @param {number} reference_rows
 * @param {Float64Array} background
 * @param {number} background_rows
 * @param {number} cols
 * @param {Float64Array} blanks
 * @param {number} blank_rows
 * @param {number} components
 * @returns {string}
 */
export function fitNetAnalyteSignal(reference, reference_rows, background, background_rows, cols, blanks, blank_rows, components) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(background, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(blanks, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        wasm.fitNetAnalyteSignal(retptr, ptr0, len0, reference_rows, ptr1, len1, background_rows, cols, ptr2, len2, blank_rows, components);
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
 * `applyNetAnalyteSignal` with a model's coefficients, background basis
 * (cols x k, row-major), blank RMS and status; JSON { signal,
 * signalToError, netSpectra? (rows) }.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} coefficients
 * @param {Float64Array} basis
 * @param {number} k
 * @param {number} blank_rms
 * @param {boolean} available
 * @param {boolean} net_spectra
 * @returns {string}
 */
export function applyNetAnalyteSignal(x, rows, cols, coefficients, basis, k, blank_rms, available, net_spectra) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(coefficients, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(basis, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        wasm.applyNetAnalyteSignal(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, k, blank_rms, available, net_spectra);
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
 * `referenceScores`: intensities `x` (rows x cols), the library (k x
 * width), the reference row; `variables` the library's input columns
 * (0-based; empty = all), axes empty for none. Returns JSON { variables,
 * basis, status (codes: 0 scored, 1 invalid intensity, 2 awaiting
 * reference, 3 unresolved component score), statusLabel, invalidChannels,
 * scores (rows) }.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} library
 * @param {number} k
 * @param {number} width
 * @param {number} reference
 * @param {Float64Array} variables
 * @param {Float64Array} scan_axis
 * @param {Float64Array} library_axis
 * @param {boolean} centered_gradient
 * @param {number} window
 * @returns {string}
 */
export function referenceRunScores(x, rows, cols, library, k, width, reference, variables, scan_axis, library_axis, centered_gradient, window) {
    let deferred7_0;
    let deferred7_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(library, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(variables, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(scan_axis, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(library_axis, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        wasm.referenceRunScores(retptr, ptr0, len0, rows, cols, ptr1, len1, k, width, reference, ptr2, len2, ptr3, len3, ptr4, len4, centered_gradient, window);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr6 = r0;
        var len6 = r1;
        if (r3) {
            ptr6 = 0; len6 = 0;
            throw takeObject(r2);
        }
        deferred7_0 = ptr6;
        deferred7_1 = len6;
        return getStringFromWasm0(ptr6, len6);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred7_0, deferred7_1, 1);
    }
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}
/**
 * `matchAssays` and `replayAnalyte` for every analyte. Scans: `status`
 * codes (as referenceRunScores returns them), `scores` (n x k, NaN where
 * unscored), `clock` (strictly increasing). Analytes: 0-based component,
 * slope, intercept. Assays: analyte index, sample and available times on
 * the clock (NaN: unknown availability), value (NaN: missing), evaluation
 * (1) or calibration (0), anchor (-1: none, -2: an unknown scan, else its
 * row), and the rank of the AssayID. Returns JSON { weights, assays
 * (matches), analytes: [{ calibrations, updates, version, raw, prediction,
 * windowStart, status }] }.
 * @param {Float64Array} status
 * @param {Float64Array} scores
 * @param {number} k
 * @param {Float64Array} clock
 * @param {Float64Array} component
 * @param {Float64Array} slope
 * @param {Float64Array} intercept
 * @param {Float64Array} analyte
 * @param {Float64Array} sample
 * @param {Float64Array} available
 * @param {Float64Array} value
 * @param {Uint8Array} evaluation
 * @param {Float64Array} anchor
 * @param {Float64Array} id_rank
 * @param {number} min_assays
 * @param {number} prediction_window
 * @returns {string}
 */
export function referenceRunReplay(status, scores, k, clock, component, slope, intercept, analyte, sample, available, value, evaluation, anchor, id_rank, min_assays, prediction_window) {
    let deferred15_0;
    let deferred15_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(status, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(clock, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(component, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(slope, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(intercept, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(analyte, wasm.__wbindgen_export_1);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(sample, wasm.__wbindgen_export_1);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayF64ToWasm0(available, wasm.__wbindgen_export_1);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArrayF64ToWasm0(value, wasm.__wbindgen_export_1);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray8ToWasm0(evaluation, wasm.__wbindgen_export_1);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArrayF64ToWasm0(anchor, wasm.__wbindgen_export_1);
        const len11 = WASM_VECTOR_LEN;
        const ptr12 = passArrayF64ToWasm0(id_rank, wasm.__wbindgen_export_1);
        const len12 = WASM_VECTOR_LEN;
        wasm.referenceRunReplay(retptr, ptr0, len0, ptr1, len1, k, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11, ptr12, len12, min_assays, prediction_window);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr14 = r0;
        var len14 = r1;
        if (r3) {
            ptr14 = 0; len14 = 0;
            throw takeObject(r2);
        }
        deferred15_0 = ptr14;
        deferred15_1 = len14;
        return getStringFromWasm0(ptr14, len14);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred15_0, deferred15_1, 1);
    }
}

/**
 * `patworks.monitoring.alignMeasurements` on the internal time axis.
 * `text` is JSON with scanRun, scanId, sampleRun, sampleId and, when
 * present, role and predictionRun. `present` flags the optional columns:
 * 1 exposures, 2 excluded, 4 sequence, 8 available, 16 role, 32 value,
 * 64 prediction times, 128 values.
 * @param {string} text
 * @param {Float64Array} scan_time
 * @param {Float64Array} exposure_start
 * @param {Float64Array} exposure_end
 * @param {Uint8Array} excluded
 * @param {Float64Array} sequence
 * @param {Float64Array} sample_time
 * @param {Float64Array} available
 * @param {Float64Array} sample_value
 * @param {Float64Array} prediction_time
 * @param {number} present
 * @param {Float64Array} values
 * @param {number} value_cols
 * @param {number} lag
 * @param {number} window
 * @param {string} aggregation
 * @param {number} min_scans
 * @param {number} min_coverage
 * @param {boolean} causal
 * @returns {AlignOutput}
 */
export function alignMeasurements(text, scan_time, exposure_start, exposure_end, excluded, sequence, sample_time, available, sample_value, prediction_time, present, values, value_cols, lag, window, aggregation, min_scans, min_coverage, causal) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(scan_time, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(exposure_start, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(exposure_end, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray8ToWasm0(excluded, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(sequence, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(sample_time, wasm.__wbindgen_export_1);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(available, wasm.__wbindgen_export_1);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayF64ToWasm0(sample_value, wasm.__wbindgen_export_1);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArrayF64ToWasm0(prediction_time, wasm.__wbindgen_export_1);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArrayF64ToWasm0(values, wasm.__wbindgen_export_1);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passStringToWasm0(aggregation, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len11 = WASM_VECTOR_LEN;
        wasm.alignMeasurements(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, present, ptr10, len10, value_cols, lag, window, ptr11, len11, min_scans, min_coverage, causal);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return AlignOutput.__wrap(r0);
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

/**
 * Port of `patworks.modelSelection.plsdaPathSearch` with fold ids.
 * `candidates_json` is a JSON list of step lists (`[]` for none);
 * `components` the counts to try; `direction` "auto", "maximize" or
 * "minimize"; `aggregation` "auto" (= "pooled"), "pooled" or "mean-fold";
 * `tolerance` NaN for none; `weights` empty for none; `record_errors`
 * false stops at the first failure (ErrorAction "error").
 * @param {string} candidates_json
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {string} labels_json
 * @param {Uint32Array} fold_ids
 * @param {Float64Array} components
 * @param {boolean} scale
 * @param {number} algorithm_number
 * @param {string} scoring
 * @param {string} direction
 * @param {string} aggregation
 * @param {number} tolerance
 * @param {Float64Array} weights
 * @param {boolean} record_errors
 * @returns {PlsdaSearchOutput}
 */
export function plsdaPathSearch(candidates_json, x, rows, cols, axis, labels_json, fold_ids, components, scale, algorithm_number, scoring, direction, aggregation, tolerance, weights, record_errors) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(candidates_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(labels_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(scoring, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passStringToWasm0(direction, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passStringToWasm0(aggregation, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_1);
        const len9 = WASM_VECTOR_LEN;
        wasm.plsdaPathSearch(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, scale, algorithm_number, ptr6, len6, ptr7, len7, ptr8, len8, tolerance, ptr9, len9, record_errors);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return PlsdaSearchOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Cross-validate a chain with selector steps followed by `model` ("pls",
 * "pcr" or "mlr"), as `crossValidateModel`: selectors and every step that
 * learns from the data are refitted on each training fold.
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
export function crossValidateChain(steps_json, model, x, y, rows, cols, axis, fold_ids, max_components, fit_intercept, scale) {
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
        wasm.crossValidateChain(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, rows, cols, ptr4, len4, ptr5, len5, max_components, fit_intercept, scale);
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
 * `intervalPLSSearch` on `x` (rows x cols) with fold ids. `options_json`:
 * width, step, ranges, mandatoryFeatures, excludedFeatures, components,
 * scale, scoring, direction, aggregation, errorAction, recipes (lists of
 * steps). Returns the result as JSON.
 * @param {string} options_json
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {string} units
 * @param {Uint32Array} fold_ids
 * @returns {string}
 */
export function intervalPlsSearch(options_json, x, y, rows, cols, axis, units, fold_ids) {
    let deferred8_0;
    let deferred8_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(units, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        wasm.intervalPlsSearch(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr7 = r0;
        var len7 = r1;
        if (r3) {
            ptr7 = 0; len7 = 0;
            throw takeObject(r2);
        }
        deferred8_0 = ptr7;
        deferred8_1 = len7;
        return getStringFromWasm0(ptr7, len7);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred8_0, deferred8_1, 1);
    }
}

/**
 * `multiIntervalPLSSearch` (strategies forward, backward, exhaustive): as
 * `intervalPlsSearch`, plus strategy, minIntervals, maxIntervals,
 * maxCandidates, stopOnNoImprovement, improvementTolerance.
 * @param {string} options_json
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {string} units
 * @param {Uint32Array} fold_ids
 * @returns {string}
 */
export function multiIntervalPlsSearch(options_json, x, y, rows, cols, axis, units, fold_ids) {
    let deferred8_0;
    let deferred8_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(units, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        wasm.multiIntervalPlsSearch(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr7 = r0;
        var len7 = r1;
        if (r3) {
            ptr7 = 0; len7 = 0;
            throw takeObject(r2);
        }
        deferred8_0 = ptr7;
        deferred8_1 = len7;
        return getStringFromWasm0(ptr7, len7);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_0(deferred8_0, deferred8_1, 1);
    }
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}
/**
 * `[score, pooled, mean, fold scores...]` of out-of-fold predictions with
 * a named metric (`search::cv_score`); `aggregation` "pooled" or
 * "mean-fold"; empty `weights` for none.
 * @param {string} metric
 * @param {string} aggregation
 * @param {Float64Array} y
 * @param {Float64Array} predictions
 * @param {Uint32Array} fold_ids
 * @param {Float64Array} weights
 * @returns {Float64Array}
 */
export function cvScore(metric, aggregation, y, predictions, fold_ids, weights) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(metric, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(aggregation, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(predictions, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_1);
        const len5 = WASM_VECTOR_LEN;
        wasm.cvScore(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v7 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 8, 8);
        return v7;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}
/**
 * 1-based ranks of selection scores (NaN: a failed candidate, rank 0), and
 * the 0-based index of the best last; empty when every candidate failed.
 * @param {Float64Array} scores
 * @param {boolean} maximize
 * @returns {Uint32Array}
 */
export function rankScores(scores, maximize) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        wasm.rankScores(retptr, ptr0, len0, maximize);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var v2 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 4, 4);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `randomizationTest(Y, PA, PB)` on rows x cols matrices; `groups`: one
 * label code per row, or empty; `loss` "squared" or "absolute"; `tail`
 * "both", "left" or "right". Returns, for q responses, `[pValue (q),
 * difference (q), scoreA (q), scoreB (q), numUnits, numPermutations, exact,
 * null (patterns x q, row-major)]`.
 * @param {Float64Array} y
 * @param {Float64Array} a
 * @param {Float64Array} b
 * @param {number} rows
 * @param {number} cols
 * @param {Uint32Array} groups
 * @param {string} loss
 * @param {string} tail
 * @param {number} num_permutations
 * @param {number} seed
 * @returns {Float64Array}
 */
export function randomizationTest(y, a, b, rows, cols, groups, loss, tail, num_permutations, seed) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(a, wasm.__wbindgen_export_1);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(b, wasm.__wbindgen_export_1);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(groups, wasm.__wbindgen_export_1);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(loss, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(tail, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
        const len5 = WASM_VECTOR_LEN;
        wasm.randomizationTest(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5, num_permutations, seed);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v7 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_0(r0, r1 * 8, 8);
        return v7;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(takeObject(mem.getUint32(i, true)));
    }
    return result;
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

const AlignOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_alignoutput_free(ptr >>> 0, 1));
/**
 * The result of `alignMeasurements`: JSON, and the averaged values.
 */
export class AlignOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(AlignOutput.prototype);
        obj.__wbg_ptr = ptr;
        AlignOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        AlignOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_alignoutput_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.alignoutput_json(retptr, this.__wbg_ptr);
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
     * Samples x value columns, row-major (empty without values).
     * @returns {Float64Array}
     */
    get averaged() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.alignoutput_averaged(retptr, this.__wbg_ptr);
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

const BatchMonitorModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_batchmonitormodel_free(ptr >>> 0, 1));
/**
 * A fitted `patworks.monitoring.BatchMonitor`.
 */
export class BatchMonitorModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(BatchMonitorModel.prototype);
        obj.__wbg_ptr = ptr;
        BatchMonitorModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BatchMonitorModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_batchmonitormodel_free(ptr, 0);
    }
    /**
     * Fit on the calibration rows. `axis` empty for none; `steps_json` a
     * JSON list of preprocessing steps ("[]" for none).
     * @param {string} steps_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {number} num_components
     * @param {number} num_bins
     * @param {number} confidence
     * @param {number} pseudo_count
     * @param {number} psi_threshold
     * @param {number} mean_shift_threshold
     * @param {boolean} resubstitution
     * @returns {BatchMonitorModel}
     */
    static fit(steps_json, x, rows, cols, axis, num_components, num_bins, confidence, pseudo_count, psi_threshold, mean_shift_threshold, resubstitution) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            wasm.batchmonitormodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, num_components, num_bins, confidence, pseudo_count, psi_threshold, mean_shift_threshold, resubstitution);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return BatchMonitorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Start a stream of new rows (shares the fitted monitor).
     * @returns {BatchMonitorStream}
     */
    stream() {
        const ret = wasm.batchmonitormodel_stream(this.__wbg_ptr);
        return BatchMonitorStream.__wrap(ret);
    }
    /**
     * The report of a new batch, as JSON.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {string}
     */
    compare(x, rows) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.batchmonitormodel_compare(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
     * Everything learnt at fit, as JSON (bin edges without the outer
     * -Inf and Inf).
     * @returns {string}
     */
    summary() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.batchmonitormodel_summary(retptr, this.__wbg_ptr);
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
}

const BatchMonitorStreamFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_batchmonitorstream_free(ptr >>> 0, 1));
/**
 * New rows of one batch, one at a time.
 */
export class BatchMonitorStream {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(BatchMonitorStream.prototype);
        obj.__wbg_ptr = ptr;
        BatchMonitorStreamFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BatchMonitorStreamFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_batchmonitorstream_free(ptr, 0);
    }
    /**
     * One raw row: [index, q, t2, qExceeded, t2Exceeded].
     * @param {Float64Array} row
     * @returns {Float64Array}
     */
    push(row) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(row, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.batchmonitorstream_push(retptr, this.__wbg_ptr, ptr0, len0);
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
     * The batch-level statistics of the rows so far, as JSON
     * (O(bins + variables): the stream keeps no rows).
     * @returns {string}
     */
    summary() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.batchmonitorstream_summary(retptr, this.__wbg_ptr);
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
}

const BiasCorrectionModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_biascorrectionmodel_free(ptr >>> 0, 1));
/**
 * A fitted slope/bias correction (`BiasCorrectedRegressor`).
 */
export class BiasCorrectionModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(BiasCorrectionModel.prototype);
        obj.__wbg_ptr = ptr;
        BiasCorrectionModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BiasCorrectionModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_biascorrectionmodel_free(ptr, 0);
    }
    /**
     * The fit as JSON: intercept, slope, weights, residuals (rows x
     * responses, row-major), rmseBefore, rmseAfter, usedSlope, iterations,
     * converged (per response) and fewSamples.
     * @returns {string}
     */
    get statistics() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.biascorrectionmodel_statistics(retptr, this.__wbg_ptr);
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
     * Fit the correction of `prediction` (rows x responses, row-major: the
     * wrapped model's predictions of the reference samples) against
     * `reference` of the same shape.
     * @param {Float64Array} prediction
     * @param {Float64Array} reference
     * @param {number} rows
     * @param {number} responses
     * @param {boolean} use_slope
     * @param {string} method
     * @param {number} min_samples
     * @param {number} max_iterations
     * @param {number} tolerance
     * @returns {BiasCorrectionModel}
     */
    static fit(prediction, reference, rows, responses, use_slope, method, min_samples, max_iterations, tolerance) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(method, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.biascorrectionmodel_fit(retptr, ptr0, len0, ptr1, len1, rows, responses, use_slope, ptr2, len2, min_samples, max_iterations, tolerance);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return BiasCorrectionModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `(raw - intercept) / slope` of new predictions (rows x responses).
     * @param {Float64Array} raw
     * @param {number} rows
     * @returns {Float64Array}
     */
    apply(raw, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.biascorrectionmodel_apply(retptr, this.__wbg_ptr, ptr0, len0, rows);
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

const GridSearchRunFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gridsearchrun_free(ptr >>> 0, 1));
/**
 * The cross-validations of a grid (`search::GridSearch`): `step()` runs one
 * unit (candidates sharing preprocessing and model), so that the caller can
 * report progress between units.
 */
export class GridSearchRun {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GridSearchRunFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gridsearchrun_free(ptr, 0);
    }
    /**
     * Candidate `k`'s out-of-fold predictions (empty when it failed).
     * @param {number} k
     * @returns {Float64Array}
     */
    predictions(k) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gridsearchrun_predictions(retptr, this.__wbg_ptr, k);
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
    get numEvaluated() {
        const ret = wasm.gridsearchrun_numEvaluated(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `candidates_json`: a JSON array of candidates (see `candidate`).
     * @param {string} candidates_json
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Uint32Array} fold_ids
     */
    constructor(candidates_json, x, y, rows, cols, axis, fold_ids) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(candidates_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            wasm.gridsearchrun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            GridSearchRunFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Run the next unit; false once every candidate has an outcome.
     * @returns {boolean}
     */
    step() {
        const ret = wasm.gridsearchrun_step(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Candidate `k`'s error as "message (id)", or "" when it has none.
     * @param {number} k
     * @returns {string}
     */
    error(k) {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gridsearchrun_error(retptr, this.__wbg_ptr, k);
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
     * @returns {number}
     */
    get numUnits() {
        const ret = wasm.gridsearchrun_numUnits(this.__wbg_ptr);
        return ret >>> 0;
    }
}

const LssModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_lssmodel_free(ptr >>> 0, 1));
/**
 * A fitted `LoadingSpaceStandardization`.
 */
export class LssModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(LssModel.prototype);
        obj.__wbg_ptr = ptr;
        LssModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        LssModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_lssmodel_free(ptr, 0);
    }
    /**
     * Fit on the designed set (rows x cols), each row's 0-based sample
     * index and temperature; reference NaN is the median designed level.
     * @param {Float64Array} design
     * @param {number} rows
     * @param {number} cols
     * @param {Uint32Array} samples
     * @param {Float64Array} temperature
     * @param {number} num_components
     * @param {number} polynomial_order
     * @param {number} reference
     * @param {string} extrapolation
     * @param {number} level_tolerance
     * @returns {LssModel}
     */
    static fit(design, rows, cols, samples, temperature, num_components, polynomial_order, reference, extrapolation, level_tolerance) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(design, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(samples, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(temperature, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(extrapolation, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.lssmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, num_components, polynomial_order, reference, ptr3, len3, level_tolerance);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return LssModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get columns() {
        const ret = wasm.lssmodel_columns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The fitted properties as JSON (coefficients as d -> p x A rows).
     * @returns {string}
     */
    get details() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.lssmodel_details(retptr, this.__wbg_ptr);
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
     * The p x A loadings at a temperature (row-major).
     * @param {number} temperature
     * @returns {Float64Array}
     */
    loadings(temperature) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.lssmodel_loadings(retptr, this.__wbg_ptr, temperature);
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
     * Standardise rows measured at `temperature` (one per row, or one).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} temperature
     * @returns {LssOutput}
     */
    transform(x, rows, temperature) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(temperature, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.lssmodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return LssOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const LssOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_lssoutput_free(ptr >>> 0, 1));
/**
 * Standardised spectra and the warning raised (Extrapolation "warn").
 */
export class LssOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(LssOutput.prototype);
        obj.__wbg_ptr = ptr;
        LssOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        LssOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_lssoutput_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get X() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.lssoutput_X(retptr, this.__wbg_ptr);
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
     * @returns {string[]}
     */
    get warnings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.lssoutput_warnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayJsValueFromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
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
     * The model `state()` describes, the same bit for bit.
     * @param {Float64Array} state
     * @returns {MlrModel}
     */
    static fromState(state) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(state, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.mlrmodel_fromState(retptr, ptr0, len0);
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
     * `solver` is PATworks' `Solver` option: `"full"` (the exact SVD only,
     * for certified results) or `"auto"` (the default, also when left out:
     * the fastest route whose error bound holds).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {string | null} [solver]
     * @returns {PcaModel}
     */
    static fit(x, rows, cols, num_components, solver) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            var ptr1 = isLikeNone(solver) ? 0 : passStringToWasm0(solver, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            var len1 = WASM_VECTOR_LEN;
            wasm.pcamodel_fit(retptr, ptr0, len0, rows, cols, num_components, ptr1, len1);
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
     * The model `state()` describes, the same bit for bit.
     * @param {Float64Array} state
     * @returns {PcrModel}
     */
    static fromState(state) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(state, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcrmodel_fromState(retptr, ptr0, len0);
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

const PermutationDrawsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_permutationdraws_free(ptr >>> 0, 1));
/**
 * Row orders of a permutation test (`permutation::Exchangeability` on
 * MATLAB's mt19937ar stream): `next()` gives the next order, 0-based.
 */
export class PermutationDraws {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PermutationDrawsFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_permutationdraws_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get numBlocks() {
        const ret = wasm.permutationdraws_numBlocks(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `blocks`, `groups`: one label code per row, or empty for none.
     * @param {number} n
     * @param {Uint32Array} blocks
     * @param {Uint32Array} groups
     * @param {number} seed
     */
    constructor(n, blocks, groups, seed) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArray32ToWasm0(blocks, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(groups, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.permutationdraws_new(retptr, n, ptr0, len0, ptr1, len1, seed);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            PermutationDrawsFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    next() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.permutationdraws_next(retptr, this.__wbg_ptr);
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
     * Refuse a supplied order that is not a permutation of the rows or
     * breaks groups or blocks.
     * @param {Float64Array} rows
     */
    check(rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.permutationdraws_check(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            if (r1) {
                throw takeObject(r0);
            }
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numUnits() {
        const ret = wasm.permutationdraws_numUnits(this.__wbg_ptr);
        return ret >>> 0;
    }
}

const PiecewiseRegistrationModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_piecewiseregistrationmodel_free(ptr >>> 0, 1));
/**
 * A fitted `PiecewiseSpectralRegistration`.
 */
export class PiecewiseRegistrationModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PiecewiseRegistrationModel.prototype);
        obj.__wbg_ptr = ptr;
        PiecewiseRegistrationModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PiecewiseRegistrationModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_piecewiseregistrationmodel_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get outputAxis() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.piecewiseregistrationmodel_outputAxis(retptr, this.__wbg_ptr);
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
    get referenceSpectrum() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.piecewiseregistrationmodel_referenceSpectrum(retptr, this.__wbg_ptr);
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
    get referencePositions() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.piecewiseregistrationmodel_referencePositions(retptr, this.__wbg_ptr);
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
     * Fit on spectra on `axis`; `windows` flat [low, high] pairs;
     * `polarity` and `names` JSON lists (one per window); `minProminence`
     * one per window; an empty `reference` is the mean spectrum.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Float64Array} windows
     * @param {number} max_shift
     * @param {string} polarity
     * @param {Float64Array} min_prominence
     * @param {Float64Array} reference
     * @param {string} names
     * @returns {PiecewiseRegistrationModel}
     */
    static fit(x, rows, cols, axis, windows, max_shift, polarity, min_prominence, reference, names) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(windows, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(polarity, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(min_prominence, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_1);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passStringToWasm0(names, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len6 = WASM_VECTOR_LEN;
            wasm.piecewiseregistrationmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, max_shift, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PiecewiseRegistrationModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    get support() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.piecewiseregistrationmodel_support(retptr, this.__wbg_ptr);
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
     * Register rows; `strict` raises UnresolvedAnchor (transform), else
     * unresolved rows are NaN (register).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {boolean} strict
     * @returns {RegistrationOutput}
     */
    register(x, rows, strict) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.piecewiseregistrationmodel_register(retptr, this.__wbg_ptr, ptr0, len0, rows, strict);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegistrationOutput.__wrap(r0);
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
     * The model `state()` describes, the same bit for bit.
     * @param {Float64Array} state
     * @returns {PlsModel}
     */
    static fromState(state) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(state, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_fromState(retptr, ptr0, len0);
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

const PlsdaModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_plsdamodel_free(ptr >>> 0, 1));
/**
 * Fitted PLS-DA model. Port of `patworks.classification.PLSDA`.
 */
export class PlsdaModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PlsdaModel.prototype);
        obj.__wbg_ptr = ptr;
        PlsdaModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PlsdaModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_plsdamodel_free(ptr, 0);
    }
    /**
     * Share of the X variance explained by each component.
     * @returns {Float64Array}
     */
    get explainedX() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_explainedX(retptr, this.__wbg_ptr);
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
     * Rows x classes softmax of minus the centroid distances.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predictProba(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_predictProba(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
        const ret = wasm.plsdamodel_numComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Minus the distances (rows x classes), or d1 - d2 (rows x 1) with two
     * classes.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    decisionFunction(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_decisionFunction(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
     * Components x rows: entry `a * rows + i` is the class of row `i`
     * with `a + 1` components.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Uint32Array}
     */
    predictClassPath(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_predictClassPath(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
     * @returns {number}
     */
    get maxStableComponents() {
        const ret = wasm.plsdamodel_maxStableComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fit `num_components` latent variables to the class labels
     * `labels_json` (one per row of `x`); `algorithm` is 1 or 2.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} labels_json
     * @param {number} num_components
     * @param {boolean} scale
     * @param {number} algorithm_number
     * @returns {PlsdaModel}
     */
    static fit(x, rows, cols, labels_json, num_components, scale, algorithm_number) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.plsdamodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, num_components, scale, algorithm_number);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PlsdaModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Calibration scores, rows x components, row-major.
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_scores(retptr, this.__wbg_ptr);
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
     * The sorted classes as a JSON list.
     * @returns {string}
     */
    get classes() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_classes(retptr, this.__wbg_ptr);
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
     * The nearest class of every row (index into `classes`).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Uint32Array}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
     * Classes x components mean calibration scores, row-major.
     * @returns {Float64Array}
     */
    get centroids() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_centroids(retptr, this.__wbg_ptr);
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
     * Rows x components scores of new rows.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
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

const PlsdaSearchOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_plsdasearchoutput_free(ptr >>> 0, 1));
/**
 * The result of `plsdaPathSearch`.
 */
export class PlsdaSearchOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PlsdaSearchOutput.prototype);
        obj.__wbg_ptr = ptr;
        PlsdaSearchOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PlsdaSearchOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_plsdasearchoutput_free(ptr, 0);
    }
    /**
     * Out-of-fold class of every row (index into `classes`) for result
     * row `row`; empty when that row failed.
     * @param {number} row
     * @returns {Uint32Array}
     */
    predictions(row) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdasearchoutput_predictions(retptr, this.__wbg_ptr, row);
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
     * Everything but the predictions, as JSON (NaN as null): `rows`
     * (candidate, numComponents, passed, meanScore, pooledScore,
     * selectionScore, rank, errorId, errorMessage, foldScores), `classes`,
     * `scoring`, `direction`, `aggregation`, `scoreTolerance`, `numFolds`,
     * best and optimal index, count and score, and the upper-limit flags.
     * @returns {string}
     */
    get summary() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdasearchoutput_summary(retptr, this.__wbg_ptr);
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
}

const PreparedCvRunFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_preparedcvrun_free(ptr >>> 0, 1));
/**
 * A pipeline prepared on given folds (`search::PreparedCv`): `run(y)` gives
 * the out-of-fold predictions for another response at the cost of the
 * model fits alone.
 */
export class PreparedCvRun {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PreparedCvRunFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_preparedcvrun_free(ptr, 0);
    }
    /**
     * @param {string} steps_json
     * @param {string} model
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Uint32Array} fold_ids
     * @param {number} components
     * @param {boolean} fit_intercept
     * @param {boolean} scale
     */
    constructor(steps_json, model, x, rows, cols, axis, fold_ids, components, fit_intercept, scale) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(model, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_1);
            const len4 = WASM_VECTOR_LEN;
            wasm.preparedcvrun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, components, fit_intercept, scale);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            PreparedCvRunFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Out-of-fold predictions of `y` with the model's components.
     * @param {Float64Array} y
     * @returns {Float64Array}
     */
    run(y) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.preparedcvrun_run(retptr, this.__wbg_ptr, ptr0, len0);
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

const ProjectionTransferFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_projectiontransfer_free(ptr >>> 0, 1));
/**
 * A fitted TOP, DOP or CCA transfer, with the interface of `TransferModel`
 * (transform, denseMap, bias, columns, warnings, unstableWindows) and its
 * fitted properties as JSON (`details`).
 */
export class ProjectionTransfer {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ProjectionTransfer.prototype);
        obj.__wbg_ptr = ptr;
        ProjectionTransferFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ProjectionTransferFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_projectiontransfer_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get unstableWindows() {
        const ret = wasm.projectiontransfer_unstableWindows(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get bias() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.projectiontransfer_bias(retptr, this.__wbg_ptr);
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
    get columns() {
        const ret = wasm.projectiontransfer_columns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The fitted properties: TOP/DOP xLoadings (p x K rows), singularValues,
     * and for DOP virtualStandards and effectiveKernelScale; CCA
     * canonicalCorrelations, weights (p x C), loadings (C x p), sourceMean,
     * targetMean.
     * @returns {string}
     */
    get details() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.projectiontransfer_details(retptr, this.__wbg_ptr);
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
     * `CanonicalCorrelationTransfer`; numCanonical NaN is Inf (all pairs).
     * @param {Float64Array} secondary
     * @param {Float64Array} primary
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {number} num_canonical
     * @returns {ProjectionTransfer}
     */
    static fitCca(secondary, primary, rows, cols, num_components, num_canonical) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.projectiontransfer_fitCca(retptr, ptr0, len0, ptr1, len1, rows, cols, num_components, num_canonical);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ProjectionTransfer.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `DynamicOrthogonalProjection`: new-condition spectra `x` (rows x cols)
     * with responses `y`; calibration spectra `source` (sourceRows x cols)
     * with responses `sourceY`; kernelScale NaN is Silverman's rule.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} y
     * @param {Float64Array} source
     * @param {number} source_rows
     * @param {Float64Array} source_y
     * @param {number} num_components
     * @param {number} kernel_scale
     * @returns {ProjectionTransfer}
     */
    static fitDop(x, rows, cols, y, source, source_rows, source_y, num_components, kernel_scale) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(source, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(source_y, wasm.__wbindgen_export_1);
            const len3 = WASM_VECTOR_LEN;
            wasm.projectiontransfer_fitDop(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, source_rows, ptr3, len3, num_components, kernel_scale);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ProjectionTransfer.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `TransferOrthogonalProjection` on paired standards: `secondary` is
     * PATworks' X, `primary` its Metadata.XSource; numComponents NaN is [].
     * @param {Float64Array} secondary
     * @param {Float64Array} primary
     * @param {number} rows
     * @param {number} cols
     * @param {string} basis
     * @param {number} num_components
     * @returns {ProjectionTransfer}
     */
    static fitTop(secondary, primary, rows, cols, basis, num_components) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(basis, wasm.__wbindgen_export_1, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.projectiontransfer_fitTop(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, num_components);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ProjectionTransfer.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {string[]}
     */
    get warnings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.projectiontransfer_warnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayJsValueFromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The map as a dense p x p matrix T (row-major): transform(X) = X T + bias.
     * @returns {Float64Array}
     */
    denseMap() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.projectiontransfer_denseMap(retptr, this.__wbg_ptr);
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
     * Transform rows (rows x columns).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.projectiontransfer_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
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

const RegistrationModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_registrationmodel_free(ptr >>> 0, 1));
/**
 * A fitted `SpectralRegistration`.
 */
export class RegistrationModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(RegistrationModel.prototype);
        obj.__wbg_ptr = ptr;
        RegistrationModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RegistrationModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_registrationmodel_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get outputAxis() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.registrationmodel_outputAxis(retptr, this.__wbg_ptr);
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
    get referenceSpectrum() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.registrationmodel_referenceSpectrum(retptr, this.__wbg_ptr);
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
     * Fit on spectra (rows x cols) on `axis`; an empty `reference` is the
     * mean calibration spectrum.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {number} max_shift
     * @param {Float64Array} reference
     * @param {number} search_points
     * @param {number} shift_tolerance
     * @returns {RegistrationModel}
     */
    static fit(x, rows, cols, axis, max_shift, reference, search_points, shift_tolerance) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_1);
            const len2 = WASM_VECTOR_LEN;
            wasm.registrationmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, max_shift, ptr2, len2, search_points, shift_tolerance);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegistrationModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    get support() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.registrationmodel_support(retptr, this.__wbg_ptr);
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
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {RegistrationOutput}
     */
    register(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.registrationmodel_register(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegistrationOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const RegistrationOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_registrationoutput_free(ptr >>> 0, 1));
/**
 * Aligned spectra (row-major) and per-row diagnostics as JSON.
 */
export class RegistrationOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(RegistrationOutput.prototype);
        obj.__wbg_ptr = ptr;
        RegistrationOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RegistrationOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_registrationoutput_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get X() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.registrationoutput_X(retptr, this.__wbg_ptr);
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
     * @returns {string}
     */
    get json() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.registrationoutput_json(retptr, this.__wbg_ptr);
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

const SupervisedPreprocessorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_supervisedpreprocessor_free(ptr >>> 0, 1));
/**
 * A chain with selector steps fitted on calibration rows and their
 * responses; the same interface as `Preprocessor`.
 */
export class SupervisedPreprocessor {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SupervisedPreprocessor.prototype);
        obj.__wbg_ptr = ptr;
        SupervisedPreprocessorFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SupervisedPreprocessorFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_supervisedpreprocessor_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get transformed() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_transformed(retptr, this.__wbg_ptr);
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
        const ret = wasm.supervisedpreprocessor_outputColumns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {string} steps_json
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @returns {SupervisedPreprocessor}
     */
    static fit(steps_json, x, y, rows, cols, axis) {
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
            wasm.supervisedpreprocessor_fit(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return SupervisedPreprocessor.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get axis() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_axis(retptr, this.__wbg_ptr);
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
     * @returns {Uint32Array}
     */
    get kept() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_kept(retptr, this.__wbg_ptr);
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
     * What every selector chose, as JSON: kind, inputColumns, support,
     * scores, selectedIntervals, bestComponents.
     * @returns {string}
     */
    get selectors() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_selectors(retptr, this.__wbg_ptr);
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
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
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

const TransferModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_transfermodel_free(ptr >>> 0, 1));
/**
 * A fitted transfer map from the secondary to the primary instrument.
 */
export class TransferModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(TransferModel.prototype);
        obj.__wbg_ptr = ptr;
        TransferModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TransferModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_transfermodel_free(ptr, 0);
    }
    /**
     * `DirectStandardization` on paired standards (row-major, rows x cols
     * each): `secondary` is PATworks' X, `primary` its Metadata.XSource.
     * @param {Float64Array} secondary
     * @param {Float64Array} primary
     * @param {number} rows
     * @param {number} cols
     * @param {boolean} background_correction
     * @returns {TransferModel}
     */
    static fitDirect(secondary, primary, rows, cols, background_correction) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.transfermodel_fitDirect(retptr, ptr0, len0, ptr1, len1, rows, cols, background_correction);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return TransferModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PiecewiseDirectStandardization`.
     * @param {Float64Array} secondary
     * @param {Float64Array} primary
     * @param {number} rows
     * @param {number} cols
     * @param {number} window_length
     * @param {number} num_components
     * @param {boolean} scale
     * @param {number} pooling_window
     * @param {boolean} background_correction
     * @returns {TransferModel}
     */
    static fitPiecewise(secondary, primary, rows, cols, window_length, num_components, scale, pooling_window, background_correction) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.transfermodel_fitPiecewise(retptr, ptr0, len0, ptr1, len1, rows, cols, window_length, num_components, scale, pooling_window, background_correction);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return TransferModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * PDS windows with fewer stable components than asked (0 otherwise).
     * @returns {number}
     */
    get unstableWindows() {
        const ret = wasm.transfermodel_unstableWindows(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `SpectralSpaceTransform`.
     * @param {Float64Array} secondary
     * @param {Float64Array} primary
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {boolean} with_mean
     * @param {boolean} with_std
     * @returns {TransferModel}
     */
    static fitSpectralSpace(secondary, primary, rows, cols, num_components, with_mean, with_std) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_1);
            const len1 = WASM_VECTOR_LEN;
            wasm.transfermodel_fitSpectralSpace(retptr, ptr0, len0, ptr1, len1, rows, cols, num_components, with_mean, with_std);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return TransferModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get bias() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.transfermodel_bias(retptr, this.__wbg_ptr);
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
    get columns() {
        const ret = wasm.transfermodel_columns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * PATworks' warnings, one per entry.
     * @returns {string[]}
     */
    get warnings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.transfermodel_warnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayJsValueFromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_0(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The dense p x p map T (row-major): transform(X) = X T + bias.
     * Refused above 2^25 values (`patworks:adaptation:TooLarge`).
     * @returns {Float64Array}
     */
    denseMap() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.transfermodel_denseMap(retptr, this.__wbg_ptr);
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
     * Map secondary spectra (rows x cols, the standards' width) into the
     * primary space.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_1);
            const len0 = WASM_VECTOR_LEN;
            wasm.transfermodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
    imports.wbg.__wbindgen_object_drop_ref = function(arg0) {
        takeObject(arg0);
    };
    imports.wbg.__wbindgen_string_new = function(arg0, arg1) {
        const ret = getStringFromWasm0(arg0, arg1);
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
        module_or_path = new URL('patworks_extra_bg.wasm', import.meta.url);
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
