let wasm;

const heap = new Array(128).fill(undefined);

heap.push(undefined, null, true, false);

function getObject(idx) { return heap[idx]; }

let cachedFloat64ArrayMemory0 = null;

function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

let cachedUint8ArrayMemory0 = null;

function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

let WASM_VECTOR_LEN = 0;

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

let cachedDataViewMemory0 = null;

function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

const cachedTextDecoder = (typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }) : { decode: () => { throw Error('TextDecoder not available') } } );

if (typeof TextDecoder !== 'undefined') { cachedTextDecoder.decode(); };

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let heap_next = heap.length;

function addHeapObject(obj) {
    if (heap_next === heap.length) heap.push(heap.length + 1);
    const idx = heap_next;
    heap_next = heap[idx];

    heap[idx] = obj;
    return idx;
}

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
        wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
        wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
    }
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

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}
/**
 * `[value, details] = patworks.metrics.evaluate(...)` of one regression
 * metric of `observed` and `predicted` (rows x cols, row-major) as JSON:
 * `value`, `metric`, `direction`, `perOutput`, the counts, and for "rpd" and
 * "rpdsep" also `label`, `denominator`, `referenceSD` and `predictionError`
 * (one per response). `weights` is empty for none. Infinite values are the
 * texts "Infinity" and "-Infinity", NaN is null.
 * @param {string} metric
 * @param {Float64Array} observed
 * @param {Float64Array} predicted
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} weights
 * @returns {string}
 */
export function evaluateMetric(metric, observed, predicted, rows, cols, weights) {
    let deferred6_0;
    let deferred6_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(metric, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(observed, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(predicted, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        wasm.evaluateMetric(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3);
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
        wasm.__wbindgen_export_1(deferred6_0, deferred6_1, 1);
    }
}

/**
 * `patworks.metrics.regressionStatistics` of `observed` and `predicted`
 * (rows x cols, row-major; NaN marks a missing value). `options_json` is a
 * JSON object with `cohorts`, `batches`, `specimenIds`, `scanIds`,
 * `conditions`, `responseNames` (lists of strings), `numBootstraps`,
 * `confidence` and `seed`. Returns the tables as JSON (NaN as null,
 * infinities as text).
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
        const ptr0 = passArrayF64ToWasm0(observed, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(predicted, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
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
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(time, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(statistic, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(method, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(included, wasm.__wbindgen_export_0);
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
        const ptr0 = passArrayF64ToWasm0(a, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(mass, wasm.__wbindgen_export_0);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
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
        const ptr0 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(incoming, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(reference_groups, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(new_groups, wasm.__wbindgen_export_0);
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
        wasm.__wbindgen_export_1(deferred6_0, deferred6_1, 1);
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
        const ptr0 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(background, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(blanks, wasm.__wbindgen_export_0);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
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
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(coefficients, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(basis, wasm.__wbindgen_export_0);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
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
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(library, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(variables, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(scan_axis, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(library_axis, wasm.__wbindgen_export_0);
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
        wasm.__wbindgen_export_1(deferred7_0, deferred7_1, 1);
    }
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
        const ptr0 = passArrayF64ToWasm0(status, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(clock, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(component, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(slope, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(intercept, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(analyte, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(sample, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayF64ToWasm0(available, wasm.__wbindgen_export_0);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArrayF64ToWasm0(value, wasm.__wbindgen_export_0);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray8ToWasm0(evaluation, wasm.__wbindgen_export_0);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArrayF64ToWasm0(anchor, wasm.__wbindgen_export_0);
        const len11 = WASM_VECTOR_LEN;
        const ptr12 = passArrayF64ToWasm0(id_rank, wasm.__wbindgen_export_0);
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
        wasm.__wbindgen_export_1(deferred15_0, deferred15_1, 1);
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
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(scan_time, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(exposure_start, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(exposure_end, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray8ToWasm0(excluded, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(sequence, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(sample_time, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(available, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayF64ToWasm0(sample_value, wasm.__wbindgen_export_0);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArrayF64ToWasm0(prediction_time, wasm.__wbindgen_export_0);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArrayF64ToWasm0(values, wasm.__wbindgen_export_0);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passStringToWasm0(aggregation, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
 * Cross-validate a chain (selector steps, orthogonal filters) followed by
 * `model` ("pls", "pcr" or "mlr"), as `crossValidateModel`: selectors,
 * filters and every step that learns from the data are refitted on each
 * training fold. `groups` holds a group code per row (empty for none; any
 * other length is `patworks:preprocessing:SampleIDsSize`): each fold's
 * selectors and filters see the codes of its training rows only. The
 * filters' nuisance matrices (`nuisance`, `shapes`; both empty for none)
 * reach every fold whole.
 * @param {string} steps_json
 * @param {string} model
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {Uint32Array} groups
 * @param {Float64Array} nuisance
 * @param {Uint32Array} shapes
 * @param {Uint32Array} fold_ids
 * @param {number} max_components
 * @param {boolean} fit_intercept
 * @param {boolean} scale
 * @returns {CvOutput}
 */
export function crossValidateChainGrouped(steps_json, model, x, y, rows, cols, axis, groups, nuisance, shapes, fold_ids, max_components, fit_intercept, scale) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(model, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
        const len8 = WASM_VECTOR_LEN;
        wasm.crossValidateChainGrouped(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, rows, cols, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, max_components, fit_intercept, scale);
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
 * spectralDistance of the rows of `x` and `y` (same width). `calibration`
 * (`calibration_rows` x cols, 0 rows for none) and `regularization` are for
 * "mahalanobis". Numbers: the n x m distances. Codes: n undefined-sample
 * flags, then m undefined-reference flags. Text: JSON `{calibrationRows,
 * calibrationRank}` (rank null unless Mahalanobis).
 * @param {Float64Array} x
 * @param {number} rows
 * @param {Float64Array} y
 * @param {number} y_rows
 * @param {number} cols
 * @param {string} method
 * @param {Float64Array} calibration
 * @param {number} calibration_rows
 * @param {number} regularization
 * @returns {ValidationOut}
 */
export function spectralDistance(x, rows, y, y_rows, cols, method, calibration, calibration_rows, regularization) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(method, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(calibration, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        wasm.spectralDistance(retptr, ptr0, len0, rows, ptr1, len1, y_rows, cols, ptr2, len2, ptr3, len3, calibration_rows, regularization);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return ValidationOut.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * detectionPerformance. `truth` and `options.noCall` are 0/1 per row;
 * options JSON `{cohort: [..], calibrationCohort, threshold, maxFalsePositiveRate,
 * specimenIds: [..] | null, calibrationUnit: "row" | "specimen", noCall: [..]}`.
 * Returns JSON `{threshold, selectionMethod, outcomes, specimens, summary, curves}`.
 * @param {Uint8Array} truth
 * @param {Float64Array} scores
 * @param {string} options_json
 * @returns {string}
 */
export function detectionPerformance(truth, scores, options_json) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray8ToWasm0(truth, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        wasm.detectionPerformance(retptr, ptr0, len0, ptr1, len1, ptr2, len2);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
    }
}

/**
 * pairedClassifierComparison of paired scans. JSON `{sampleIds, specimenIds
 * (or null), observed, predictionA, predictionB, classOrder (or null)}`
 * ("" = no class). Returns JSON `{unit, units: {...}, test: {...},
 * bothCorrect, bothWrong, classOrder, confusionA, confusionB, accuracy,
 * balancedAccuracy, mcc}` (pairs [A, B]).
 * @param {string} json
 * @returns {string}
 */
export function pairedClassifierComparison(json) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.pairedClassifierComparison(retptr, ptr0, len0);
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
        wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
    }
}

/**
 * mccvOutlierMap of raw rows `x` and response `y`. `template_json`:
 * `{"kind": "plain", "components": A, "scale": false}` or `{"kind":
 * "pipeline", "steps": [...], "model": "pls" | "pcr" | "mlr", "components",
 * "fitIntercept", "scale"}`; `options_json`: `{numResamples,
 * sampleFraction, groups (codes or null), thresholdZ, seed}`. `axis`:
 * empty for none. `step_groups`, `nuisance` and `shapes` are for the
 * steps, as in `SupervisedPreprocessor.fitGrouped`. Numbers: `[n, B, meanCutoff, sdCutoff, pooledRMSE,
 * failedSplits, trainUnits, units]`, then n each of test count, mean
 * absolute error, mean signed error, error SD, RMSE, then the n x B errors.
 * Codes: the category of each row (0 inlier, 1 y-error-suspect, 2
 * leverage-sensitive, 3 joint-outlier).
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {Float64Array} axis
 * @param {string} template_json
 * @param {string} options_json
 * @param {Uint32Array} step_groups
 * @param {Float64Array} nuisance
 * @param {Uint32Array} shapes
 * @returns {ValidationOut}
 */
export function mccvOutlierMap(x, rows, cols, y, axis, template_json, options_json, step_groups, nuisance, shapes) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(template_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(step_groups, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        wasm.mccvOutlierMap(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return ValidationOut.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * compareChallenges' rule. JSON `{grid, mandatory, procedures: [{statuses,
 * nominalRMSEP, nominalCoverage, passingRange}, x2]}` (null = NaN).
 * Returns JSON `{procedures: [{qualified, mandatoryTested, mandatoryPassed,
 * firstMandatoryFailure, nominalRMSEP, nominalCoverage, lowerPassing,
 * upperPassing, rank}, x2], recommended (0, 1 or null)}`.
 * @param {string} json
 * @returns {string}
 */
export function compareChallenges(json) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.compareChallenges(retptr, ptr0, len0);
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
        wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
    }
}

/**
 * The standard normal draws a challenge uses for repeat `r` (1-based):
 * block 2r - 1 (detector noise) and 2r (noise component), n x p each in
 * column-major order, from `RandStream('mt19937ar', Seed=seed)`. For the
 * checks: lets a script reproduce a noisy challenge by hand.
 * @param {number} seed
 * @param {number} rows
 * @param {number} cols
 * @param {number} block
 * @returns {Float64Array}
 */
export function challengeNoise(seed, rows, cols, block) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.challengeNoise(retptr, seed, rows, cols, block);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v1 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v1;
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
        const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(points, wasm.__wbindgen_export_0);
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
 * `makeSplits(n, Method="holdout", TestFraction, Seed, Groups)`: 1 for the
 * calibration (test) rows, 0 for the proper-training rows. `groups`: a
 * 0-based code per row in order of first appearance, or empty.
 * @param {number} n
 * @param {number} fraction
 * @param {number} seed
 * @param {Uint32Array} groups
 * @returns {Uint8Array}
 */
export function conformalHoldout(n, fraction, seed, groups) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        wasm.conformalHoldout(retptr, n, fraction, seed, ptr0, len0);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayU8FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 1, 1);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `groupSummary` of pairedModelComparison: 18 numbers per group:
 * appearances, uniqueSamples, pairs, missingPairs, zeroWeightPairs,
 * weightSum, then A and B of RMSE, MAE, bias, SEP, Syx and slope.
 * @param {Uint32Array} samples
 * @param {Float64Array} observed
 * @param {Float64Array} a
 * @param {Float64Array} b
 * @param {Float64Array} weights
 * @param {Uint32Array} groups
 * @param {number} count
 * @returns {Float64Array}
 */
export function pairedSummary(samples, observed, a, b, weights, groups, count) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray32ToWasm0(samples, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(observed, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(a, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(b, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        wasm.pairedSummary(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, count);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v7 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v7;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `pairedIntervals`: for DeltaRMSE, DeltaMAE and DeltaBias in turn,
 * `[lower, upper, clusters, validReplicates]`. `clusters` is the 0-based
 * unit of each appearance in sorted order of the unit labels.
 * @param {Uint32Array} samples
 * @param {Float64Array} observed
 * @param {Float64Array} a
 * @param {Float64Array} b
 * @param {Float64Array} weights
 * @param {Uint32Array} clusters
 * @param {number} count
 * @param {number} num_bootstraps
 * @param {number} confidence
 * @param {number} seed
 * @param {Float64Array} estimates
 * @returns {Float64Array}
 */
export function pairedIntervals(samples, observed, a, b, weights, clusters, count, num_bootstraps, confidence, seed, estimates) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray32ToWasm0(samples, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(observed, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(a, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(b, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(clusters, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(estimates, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        wasm.pairedIntervals(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, count, num_bootstraps, confidence, seed, ptr6, len6);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v8 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v8;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `bootstrapPLS` (`kind` "pls") or `bootstrapPCA` ("pca") of the raw
 * spectra `x` with the preprocessing `steps_json`; `y` the responses
 * (PLS; of several row by row), `axis` (empty for none), `query` new spectra (`query_rows` rows,
 * 0 for none); options as JSON (see `bootstrap_options`).
 * @param {string} kind
 * @param {string} steps_json
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {Float64Array} axis
 * @param {number} components
 * @param {boolean} scale
 * @param {string} options_json
 * @param {Float64Array} query
 * @param {number} query_rows
 * @returns {Packed}
 */
export function latentBootstrap(kind, steps_json, x, rows, cols, y, axis, components, scale, options_json, query, query_rows) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(kind, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(query, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        wasm.latentBootstrap(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, components, scale, ptr5, len5, ptr6, len6, query_rows);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return Packed.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `latentBootstrap` with the preprocessing as a chain (`chain_json`, as
 * `SupervisedPreprocessor.fitGrouped` takes it: orthogonal filters and
 * smoothers with plain steps, their nuisance matrices in `nuisance` /
 * `shapes`) refitted in every replicate with the replicate's responses
 * and the group codes of its rows (`groups`, empty for none);
 * `query_groups` those of the query's rows, in the same coding.
 * @param {string} kind
 * @param {string} chain_json
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {Float64Array} axis
 * @param {number} components
 * @param {boolean} scale
 * @param {string} options_json
 * @param {Float64Array} query
 * @param {number} query_rows
 * @param {Uint32Array} groups
 * @param {Float64Array} nuisance
 * @param {Uint32Array} shapes
 * @param {Uint32Array} query_groups
 * @returns {Packed}
 */
export function latentBootstrapChain(kind, chain_json, x, rows, cols, y, axis, components, scale, options_json, query, query_rows, groups, nuisance, shapes, query_groups) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(kind, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(chain_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArrayF64ToWasm0(query, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray32ToWasm0(query_groups, wasm.__wbindgen_export_0);
        const len10 = WASM_VECTOR_LEN;
        wasm.latentBootstrapChain(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, components, scale, ptr5, len5, ptr6, len6, query_rows, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return Packed.__wrap(r0);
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
        const ptr0 = passStringToWasm0(candidates_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(scoring, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passStringToWasm0(direction, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passStringToWasm0(aggregation, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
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
 * CovSel on `x` (rows x cols) and `y` (rows x responses, row-major):
 * `{ topK, scaleResponses, responseWeights }`. Returns selectionOrder,
 * contributions (topK x responses, row-major), responseScale, support.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {number} responses
 * @param {string} options_json
 * @returns {string}
 */
export function covSelFit(x, rows, cols, y, responses, options_json) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        wasm.covSelFit(retptr, ptr0, len0, rows, cols, ptr1, len1, responses, ptr2, len2);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
    }
}

/**
 * rPLS on `x` and one response: `{ numComponents, maxIterations,
 * threshold, tolerance }`. Returns weightPath (rounds + 1 rows, row-major),
 * componentsUsed, converged, support.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {string} options_json
 * @returns {string}
 */
export function recursivePlsFit(x, rows, cols, y, options_json) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        wasm.recursivePlsFit(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
    }
}

/**
 * nextReferenceSample. Codes: specimen code per row (first-appearance
 * order) or empty for "each row its own specimen".
 * @param {Float64Array} x_cal
 * @param {number} cal_rows
 * @param {number} cols
 * @param {Float64Array} y_cal
 * @param {Float64Array} x_pool
 * @param {number} pool_rows
 * @param {Float64Array} predicted
 * @param {string} method
 * @param {Uint32Array} cal_codes
 * @param {Uint32Array} pool_codes
 * @returns {string}
 */
export function nextReferenceSample(x_cal, cal_rows, cols, y_cal, x_pool, pool_rows, predicted, method, cal_codes, pool_codes) {
    let deferred9_0;
    let deferred9_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x_cal, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y_cal, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(x_pool, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(predicted, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(method, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(cal_codes, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(pool_codes, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        wasm.nextReferenceSample(retptr, ptr0, len0, cal_rows, cols, ptr1, len1, ptr2, len2, pool_rows, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr8 = r0;
        var len8 = r1;
        if (r3) {
            ptr8 = 0; len8 = 0;
            throw takeObject(r2);
        }
        deferred9_0 = ptr8;
        deferred9_1 = len8;
        return getStringFromWasm0(ptr8, len8);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_1(deferred9_0, deferred9_1, 1);
    }
}

/**
 * selectAssayBatch: calibration `x`, `y`; `pool` scans with a specimen
 * code each.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {Float64Array} pool
 * @param {number} pool_rows
 * @param {Uint32Array} pool_codes
 * @param {number} batch_size
 * @param {number} noise
 * @returns {string}
 */
export function selectAssayBatch(x, rows, cols, y, pool, pool_rows, pool_codes, batch_size, noise) {
    let deferred6_0;
    let deferred6_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(pool, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(pool_codes, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        wasm.selectAssayBatch(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, pool_rows, ptr3, len3, batch_size, noise);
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
        wasm.__wbindgen_export_1(deferred6_0, deferred6_1, 1);
    }
}

/**
 * sampleParameters: `[{ name, type, lower, upper } | { name, type:
 * "categorical", count }]`; returns settings x count values (row-major),
 * categorical ones as 0-based positions.
 * @param {string} descriptors_json
 * @param {number} num_candidates
 * @param {number} seed
 * @returns {Float64Array}
 */
export function sampleParameters(descriptors_json, num_candidates, seed) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(descriptors_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.sampleParameters(retptr, ptr0, len0, num_candidates, seed);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
 * randomSearch's draw of `k` of `n` candidates (0-based, drawn order).
 * @param {number} n
 * @param {number} k
 * @param {number} seed
 * @returns {Uint32Array}
 */
export function randomSearchIndices(n, k, seed) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.randomSearchIndices(retptr, n, k, seed);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v1 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 4, 4);
        return v1;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * selectionStability's subsamples: rows of each (JSON list of lists).
 * @param {Uint32Array} units
 * @param {number} num_resamples
 * @param {number} fraction
 * @param {number} seed
 * @returns {string}
 */
export function stabilityResamples(units, num_resamples, fraction, seed) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray32ToWasm0(units, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        wasm.stabilityResamples(retptr, ptr0, len0, num_resamples, fraction, seed);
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
        wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
    }
}

/**
 * The stability summaries of `count` masks of `p` variables (row-major
 * 0/1), with an optional band code per variable.
 * @param {Uint8Array} supports
 * @param {number} count_
 * @param {number} p
 * @param {Uint32Array} bands
 * @returns {string}
 */
export function stabilitySummary(supports, count_, p, bands) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray8ToWasm0(supports, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(bands, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        wasm.stabilitySummary(retptr, ptr0, len0, count_, p, ptr1, len1);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

/**
 * runScreen's Pareto front, sweet spot and rank of `models_json` (one
 * `{ rmsecv, ratio, ratioInfinite, components, passed, foldRmse }` per
 * model). `tolerance` is the fraction, or NaN for "1se".
 * @param {string} models_json
 * @param {number} tolerance
 * @param {number} max_ratio
 * @param {string} choose
 * @returns {string}
 */
export function rankScreen(models_json, tolerance, max_ratio, choose) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(models_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(choose, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        wasm.rankScreen(retptr, ptr0, len0, tolerance, max_ratio, ptr1, len1);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

/**
 * `rankScreen` of a PLS-DA screen: `{ balancedErrorCV, ratio,
 * ratioInfinite, components, passed, foldErrors }` per model, `tolerance`
 * an error rate added to the lowest, or NaN for "1se".
 * @param {string} models_json
 * @param {number} tolerance
 * @param {number} max_ratio
 * @param {string} choose
 * @returns {string}
 */
export function rankClassScreen(models_json, tolerance, max_ratio, choose) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(models_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(choose, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        wasm.rankClassScreen(retptr, ptr0, len0, tolerance, max_ratio, ptr1, len1);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}
/**
 * modelContributions of the model-input rows `x` for class `class`
 * (0-based) of a fitted SIMCA (layout of `pack_contributions`).
 * @param {SimcaModel} model
 * @param {number} _class
 * @param {Float64Array} x
 * @param {number} rows
 * @returns {ModelsOutput}
 */
export function simcaClassContributions(model, _class, x, rows) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        _assertClass(model, SimcaModel);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        wasm.simcaClassContributions(retptr, model.__wbg_ptr, _class, ptr0, len0, rows);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return ModelsOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * sampleDiagnostics of a PLS-DA model: training rows `x` (model input)
 * with class indices `labels` (0-based), other rows with theirs (-1: no
 * label or not a class). `response` 1-based class. Numbers: the table
 * layout, then per row (training then other) the class index (NaN none)
 * and the predicted class index. Text "plsda".
 * @param {PlsdaModel} model
 * @param {Float64Array} x
 * @param {number} rows
 * @param {Float64Array} labels
 * @param {Float64Array} other
 * @param {number} other_rows
 * @param {Float64Array} other_labels
 * @param {number} response
 * @param {number} confidence
 * @returns {ModelsOutput}
 */
export function plsdaSampleDiagnostics(model, x, rows, labels, other, other_rows, other_labels, response, confidence) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        _assertClass(model, PlsdaModel);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(labels, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(other_labels, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        wasm.plsdaSampleDiagnostics(retptr, model.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, response, confidence);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return ModelsOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}
/**
 * sampleDiagnostics of a KernelPLS model (the table layout; text
 * "kernelpls") for the response in place `response` (from 1; none: the first),
 * of which `y` and `y_other` are the references, NaN for a row without one.
 * @param {RegressorModel} model
 * @param {Float64Array} x
 * @param {number} rows
 * @param {Float64Array} y
 * @param {Float64Array} other
 * @param {number} other_rows
 * @param {Float64Array} y_other
 * @param {number | null} [response]
 * @returns {ModelsOutput}
 */
export function kernelPlsSampleDiagnostics(model, x, rows, y, other, other_rows, y_other, response) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        _assertClass(model, RegressorModel);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(y_other, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        wasm.kernelPlsSampleDiagnostics(retptr, model.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, !isLikeNone(response), isLikeNone(response) ? 0 : response);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return ModelsOutput.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * predictionMetrics of one response: `[RMSE, MAE, Bias, SEP, Syx, R2,
 * Slope, Intercept, ReferenceSD, RPD, NumSamples]`.
 * @param {Float64Array} truth
 * @param {Float64Array} prediction
 * @returns {Float64Array}
 */
export function predictionMetrics(truth, prediction) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(truth, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        wasm.predictionMetrics(retptr, ptr0, len0, ptr1, len1);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v3 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v3;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * R² `score`; `weights` empty for none; `pls` true for PLS.score's rules.
 * @param {Float64Array} truth
 * @param {Float64Array} prediction
 * @param {Float64Array} weights
 * @param {boolean} pls
 * @returns {number}
 */
export function r2Score(truth, prediction, weights, pls) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(truth, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        wasm.r2Score(retptr, ptr0, len0, ptr1, len1, ptr2, len2, pls);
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
 * `intervalPLSSearch` on `x` (rows x cols) with fold ids, or with `splits`
 * where it is not empty (as `GridSearchRun` takes them; bestPredictions are
 * then those of one split after the other), and `weights` of the rows for the
 * scores (empty for none). `options_json`:
 * width, step, ranges, mandatoryFeatures, excludedFeatures, components,
 * scale, scoring, direction, aggregation, errorAction, recipes (lists of
 * steps). `y` may hold several responses, row by row, and bestPredictions then
 * do. `groups`, `nuisance` and `shapes` are for the recipes' steps, as in
 * `SupervisedPreprocessor.fitGrouped`. Returns the result as JSON.
 * @param {string} options_json
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} axis
 * @param {string} units
 * @param {Uint32Array} fold_ids
 * @param {Uint32Array} groups
 * @param {Float64Array} nuisance
 * @param {Uint32Array} shapes
 * @param {Uint32Array} splits
 * @param {Float64Array} weights
 * @returns {string}
 */
export function intervalPlsSearch(options_json, x, y, rows, cols, axis, units, fold_ids, groups, nuisance, shapes, splits, weights) {
    let deferred13_0;
    let deferred13_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(units, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len10 = WASM_VECTOR_LEN;
        wasm.intervalPlsSearch(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr12 = r0;
        var len12 = r1;
        if (r3) {
            ptr12 = 0; len12 = 0;
            throw takeObject(r2);
        }
        deferred13_0 = ptr12;
        deferred13_1 = len12;
        return getStringFromWasm0(ptr12, len12);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_1(deferred13_0, deferred13_1, 1);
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
 * @param {Uint32Array} groups
 * @param {Float64Array} nuisance
 * @param {Uint32Array} shapes
 * @param {Uint32Array} splits
 * @param {Float64Array} weights
 * @returns {string}
 */
export function multiIntervalPlsSearch(options_json, x, y, rows, cols, axis, units, fold_ids, groups, nuisance, shapes, splits, weights) {
    let deferred13_0;
    let deferred13_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(units, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len10 = WASM_VECTOR_LEN;
        wasm.multiIntervalPlsSearch(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr12 = r0;
        var len12 = r1;
        if (r3) {
            ptr12 = 0; len12 = 0;
            throw takeObject(r2);
        }
        deferred13_0 = ptr12;
        deferred13_1 = len12;
        return getStringFromWasm0(ptr12, len12);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export_1(deferred13_0, deferred13_1, 1);
    }
}

/**
 * The words of `RandomState(seed)` (seed: integer 0..2^32-1).
 * @param {number} seed
 * @returns {Uint32Array}
 */
export function augmentSeedState(seed) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.augmentSeedState(retptr, seed);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v1 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 4, 4);
        return v1;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Check a stream's words (setState): an error unless they are a stream's.
 * @param {Uint32Array} words
 */
export function augmentCheckState(words) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArray32ToWasm0(words, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        wasm.augmentCheckState(retptr, ptr0, len0);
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
 * One augmenter's transform: `op` is `{"op": "AddNoise", "Scale": 0.01, ...}`.
 * @param {string} op
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Uint32Array} words
 * @returns {Float64Array}
 */
export function augmentTransform(op, x, rows, cols, words) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(op, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        var ptr2 = passArray32ToWasm0(words, wasm.__wbindgen_export_0);
        var len2 = WASM_VECTOR_LEN;
        wasm.augmentTransform(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, addHeapObject(words));
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v4 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v4;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Check an augmenter's options (the constructor): its name, or an error.
 * @param {string} op
 * @returns {string}
 */
export function augmentCheck(op) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(op, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        wasm.augmentCheck(retptr, ptr0, len0);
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
        wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
    }
}

/**
 * `asca`: `codes` holds 0-based level codes, rows x factors row-major;
 * `levels` the level count of each factor.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {Uint32Array} codes
 * @param {Uint32Array} levels
 * @param {number} num_components
 * @param {boolean} scale
 * @returns {string}
 */
export function doeAsca(x, rows, cols, codes, levels, num_components, scale) {
    let deferred5_0;
    let deferred5_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(codes, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(levels, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        wasm.doeAsca(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, num_components, scale);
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
        wasm.__wbindgen_export_1(deferred5_0, deferred5_1, 1);
    }
}

/**
 * ScatterShift's PolynomialBasis for `cols` variables: cols x (order+1), row-major.
 * @param {number} cols
 * @param {number} order
 * @returns {Float64Array}
 */
export function augmentScatterBasis(cols, order) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.augmentScatterBasis(retptr, cols, order);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v1 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v1;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * RandomState draws: `kind` uniform (a = low, b = high), normal (a =
 * location, b = scale), exponential (a = scale), randint (a = low, b =
 * exclusive high), choice (from `values`), poisson (one count per entry of
 * `values`, the rates); `count` values (poisson: one per rate).
 * @param {string} kind
 * @param {number} a
 * @param {number} b
 * @param {number} count
 * @param {Float64Array} values
 * @param {Uint32Array} words
 * @returns {Float64Array}
 */
export function augmentDraw(kind, a, b, count, values, words) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(kind, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(values, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        var ptr2 = passArray32ToWasm0(words, wasm.__wbindgen_export_0);
        var len2 = WASM_VECTOR_LEN;
        wasm.augmentDraw(retptr, ptr0, len0, a, b, count, ptr1, len1, ptr2, len2, addHeapObject(words));
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v4 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v4;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `modelMatrix`: coded runs (rows x factors), the factors as JSON, the
 * model, and explicit exponent rows (`terms`: JSON rows, or "" for none).
 * @param {Float64Array} coded
 * @param {number} rows
 * @param {number} cols
 * @param {string} factors
 * @param {string} model
 * @param {string} terms
 * @returns {string}
 */
export function doeModelMatrix(coded, rows, cols, factors, model, terms) {
    let deferred6_0;
    let deferred6_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(coded, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(factors, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(model, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(terms, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len3 = WASM_VECTOR_LEN;
        wasm.doeModelMatrix(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3);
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
        wasm.__wbindgen_export_1(deferred6_0, deferred6_1, 1);
    }
}

/**
 * `ResponseSurfaceModel`: OLS of `y` (rows x ycols) on the model matrix.
 * @param {Float64Array} matrix
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} y
 * @param {number} ycols
 * @returns {string}
 */
export function doeFitSurface(matrix, rows, cols, y, ycols) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(matrix, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        wasm.doeFitSurface(retptr, ptr0, len0, rows, cols, ptr1, len1, ycols);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

/**
 * `predict` of a response surface given by its parts (from doeFitSurface).
 * @param {Float64Array} matrix
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} coefficients
 * @param {number} ycols
 * @param {Float64Array} r_factor
 * @param {number} dfe
 * @param {Float64Array} residual_variance
 * @param {number} confidence
 * @param {boolean} prediction_interval
 * @returns {string}
 */
export function doePredictSurface(matrix, rows, cols, coefficients, ycols, r_factor, dfe, residual_variance, confidence, prediction_interval) {
    let deferred6_0;
    let deferred6_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(matrix, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(coefficients, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(r_factor, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(residual_variance, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        wasm.doePredictSurface(retptr, ptr0, len0, rows, cols, ptr1, len1, ycols, ptr2, len2, dfe, ptr3, len3, confidence, prediction_interval);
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
        wasm.__wbindgen_export_1(deferred6_0, deferred6_1, 1);
    }
}

/**
 * `diagnostics` of a model matrix; `prediction` (prows x cols) may be empty
 * with prows = -1 for none.
 * @param {Float64Array} matrix
 * @param {number} rows
 * @param {number} cols
 * @param {Float64Array} prediction
 * @param {number} prows
 * @returns {string}
 */
export function doeDiagnostics(matrix, rows, cols, prediction, prows) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(matrix, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        wasm.doeDiagnostics(retptr, ptr0, len0, rows, cols, ptr1, len1, prows);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

/**
 * `desirability`: `settings` is `{ goals: [...], bounds: [[lo, hi], ...],
 * targets: [...] (null where unused), weights: [...], importance: [...] }`,
 * one entry per response.
 * @param {Float64Array} prediction
 * @param {number} rows
 * @param {number} cols
 * @param {string} settings
 * @returns {string}
 */
export function doeDesirability(prediction, rows, cols, settings) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(settings, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        wasm.doeDesirability(retptr, ptr0, len0, rows, cols, ptr1, len1);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

/**
 * `predictionMetrics` of concentrations (rows x cols each) as JSON: RMSE,
 * MAE, Bias, SEP, Syx, R2, Slope, Intercept, ReferenceSD, RPD (one per
 * column), NumSamples.
 * @param {Float64Array} truth
 * @param {Float64Array} prediction
 * @param {number} rows
 * @param {number} cols
 * @returns {string}
 */
export function mixtureMetrics(truth, prediction, rows, cols) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(truth, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        wasm.mixtureMetrics(retptr, ptr0, len0, ptr1, len1, rows, cols);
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
        wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
    }
}

/**
 * `makeSplits(n, ...)`. `num_folds` 0 = not given; `initial_train_size`
 * and `test_size` NaN = not given; empty arrays = not given. Returns
 * `{ splits: [{ train, test, gap?, repeat?, fold? }], testCounts }`
 * (0-based rows).
 * @param {number} n
 * @param {string} method
 * @param {number} num_folds
 * @param {number} block_size
 * @param {number} seed
 * @param {number} test_fraction
 * @param {number} num_repeats
 * @param {number} initial_train_size
 * @param {number} test_size
 * @param {number} gap
 * @param {Uint32Array} groups
 * @param {Uint32Array} labels
 * @param {Uint32Array} fold_codes
 * @param {Float64Array} fold_locks
 * @returns {string}
 */
export function makeSplitDesigns(n, method, num_folds, block_size, seed, test_fraction, num_repeats, initial_train_size, test_size, gap, groups, labels, fold_codes, fold_locks) {
    let deferred7_0;
    let deferred7_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(method, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(labels, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(fold_codes, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArrayF64ToWasm0(fold_locks, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        wasm.makeSplitDesigns(retptr, n, ptr0, len0, num_folds, block_size, seed, test_fraction, num_repeats, initial_train_size, test_size, gap, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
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
        wasm.__wbindgen_export_1(deferred7_0, deferred7_1, 1);
    }
}

/**
 * 1 for every scan the study uses (no exclusion reason), 0 otherwise.
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {string} study_json
 * @returns {Uint8Array}
 */
export function spectralPrecisionUsed(x, rows, cols, study_json) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(study_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        wasm.spectralPrecisionUsed(retptr, ptr0, len0, rows, cols, ptr1, len1);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v3 = getArrayU8FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 1, 1);
        return v3;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * `assessSpectralPrecision`. `model`: "none", "coefficients" (values p x q)
 * or "predictions" (values: one row of q per used scan).
 * @param {Float64Array} x
 * @param {number} rows
 * @param {number} cols
 * @param {string} study_json
 * @param {string} model
 * @param {Float64Array} values
 * @param {number} q
 * @param {string} options_json
 * @returns {string}
 */
export function assessSpectralPrecision(x, rows, cols, study_json, model, values, q, options_json) {
    let deferred7_0;
    let deferred7_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(study_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(model, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(values, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        wasm.assessSpectralPrecision(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3, q, ptr4, len4);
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
        wasm.__wbindgen_export_1(deferred7_0, deferred7_1, 1);
    }
}

/**
 * Fit one `CARSSelector`, `MCUVESelector` or `SPASelector` step (JSON, as
 * in a chain) on `x` (rows x cols, row-major) and `y`, `responses` values
 * per row (1 when not given; `y` empty for SPA); `groups` are one code per row for a `GroupField`. Returns JSON:
 * kind, support (one flag per variable), scores (MC-UVE's FeatureScores)
 * and details (the fitted properties; non-finite numbers as null,
 * "Infinity" or "-Infinity").
 * @param {string} step_json
 * @param {Float64Array} x
 * @param {Float64Array} y
 * @param {number} rows
 * @param {number} cols
 * @param {Uint32Array | null} [groups]
 * @param {number | null} [responses]
 * @returns {string}
 */
export function fitVariableSelector(step_json, x, y, rows, cols, groups, responses) {
    let deferred6_0;
    let deferred6_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(step_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        var ptr3 = isLikeNone(groups) ? 0 : passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        var len3 = WASM_VECTOR_LEN;
        wasm.fitVariableSelector(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, !isLikeNone(responses), isLikeNone(responses) ? 0 : responses);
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
        wasm.__wbindgen_export_1(deferred6_0, deferred6_1, 1);
    }
}

/**
 * Spectra that have gone through a baseline or smoother step so far, for the
 * checks: a leading one is applied once per validation, not once per fold.
 * @returns {number}
 */
export function rowsSmoothed() {
    const ret = wasm.rowsSmoothed();
    return ret >>> 0;
}

/**
 * `[score, pooled, mean, fold scores...]` of held-out predictions (as
 * `GridSearchRun.predictions` orders them) with a named metric
 * (`search::cv_score`); `aggregation` "pooled" or "mean-fold"; empty
 * `weights` for none.
 * @param {string} metric
 * @param {string} aggregation
 * @param {Float64Array} y
 * @param {Float64Array} predictions
 * @param {Uint32Array} fold_ids
 * @param {Float64Array} weights
 * @param {Uint32Array} splits
 * @returns {Float64Array}
 */
export function cvScore(metric, aggregation, y, predictions, fold_ids, weights, splits) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(metric, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(aggregation, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF64ToWasm0(predictions, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
        const len6 = WASM_VECTOR_LEN;
        wasm.cvScore(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v8 = getArrayF64FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v8;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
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
        const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        wasm.rankScores(retptr, ptr0, len0, maximize);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var v2 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
        const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(a, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(b, wasm.__wbindgen_export_0);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(loss, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(tail, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
        wasm.__wbindgen_export_1(r0, r1 * 8, 8);
        return v7;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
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

let cachedInt32ArrayMemory0 = null;

function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
     * JSON list of preprocessing steps ("[]" for none); `groups`,
     * `nuisance` and `shapes` as `SupervisedPreprocessor.fitGrouped` takes
     * them.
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @returns {BatchMonitorModel}
     */
    static fit(steps_json, x, rows, cols, axis, num_components, num_bins, confidence, pseudo_count, psi_threshold, mean_shift_threshold, resubstitution, groups, nuisance, shapes) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            wasm.batchmonitormodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, num_components, num_bins, confidence, pseudo_count, psi_threshold, mean_shift_threshold, resubstitution, ptr3, len3, ptr4, len4, ptr5, len5);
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
     * The report of a new batch, as JSON; `groups` a code per row as those
     * of the fit, or empty.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Uint32Array} groups
     * @returns {string}
     */
    compare(x, rows, groups) {
        let deferred4_0;
        let deferred4_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.batchmonitormodel_compare(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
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
            wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
     * One raw row and its group code (or none): [index, q, t2, qExceeded,
     * t2Exceeded].
     * @param {Float64Array} row
     * @param {Uint32Array} group
     * @returns {Float64Array}
     */
    push(row, group) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(row, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(group, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.batchmonitorstream_push(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            const ptr0 = passArrayF64ToWasm0(prediction, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(method, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
            const ptr0 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ChallengePlanFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_challengeplan_free(ptr >>> 0, 1));
/**
 * A challenge study (see `patworks_core::challenge`): the design, the
 * disturbed copies and the judgement.
 */
export class ChallengePlan {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ChallengePlanFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_challengeplan_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get fingerprint() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_fingerprint(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Component sizes per unit severity, in COMPONENTS order.
     * @returns {Float64Array}
     */
    get coefficients() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_coefficients(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {boolean}
     */
    get nominalAdded() {
        const ret = wasm.challengeplan_nominalAdded(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get nominalIndex() {
        const ret = wasm.challengeplan_nominalIndex(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get computedRepeats() {
        const ret = wasm.challengeplan_computedRepeats(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Resolve the study of raw rows `x`. `options_json`: `{limit, criterion
     * ("MaxAbsChange" | "MaxRMSEP"), y (null entries = none, or null),
     * axis, required (0/1 per channel, or null), edgePolicy ("abstain" |
     * "error"), mandatoryRange ([low, high] or null), minCoverage, noiseSD,
     * seed, combination ({name: coefficient}), numRepeats, repeatQuantile}`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} kind
     * @param {Float64Array} severity
     * @param {string} options_json
     */
    constructor(x, rows, cols, kind, severity, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(kind, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(severity, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.challengeplan_new(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            ChallengePlanFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * 0-based broadening edge channels at severity `k`.
     * @param {number} k
     * @returns {Uint32Array}
     */
    edge(k) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_edge(retptr, this.__wbg_ptr, k);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Sorted severities with 0.
     * @returns {Float64Array}
     */
    get grid() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_grid(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * 0-based channels lost at severity `k`.
     * @param {number} k
     * @returns {Uint32Array}
     */
    lost(k) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_lost(retptr, this.__wbg_ptr, k);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The required-channel probe (empty when every channel is required).
     * @returns {Float64Array}
     */
    probe() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_probe(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @param {number} k
     * @returns {boolean}
     */
    abstains(k) {
        const ret = wasm.challengeplan_abstains(this.__wbg_ptr, k);
        return ret !== 0;
    }
    /**
     * @returns {Uint8Array}
     */
    get required() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_required(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The disturbed raw rows of severity `k` (0-based), repeat `r`
     * (1-based; repeats in increasing order).
     * @param {number} k
     * @param {number} r
     * @returns {Float64Array}
     */
    disturbed(k, r) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_disturbed(retptr, this.__wbg_ptr, k, r);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get mandatory() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.challengeplan_mandatory(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Judge the study (layout of `challenged`, `t2`, `q`: index
     * `(k * R + r) * n + i`; empty `t2` and `q` without diagnostics).
     * Codes: the failed-sample flags, then the alarm flags. Text: JSON
     * `{summary, boundaries, passingRange, qualified, mandatoryFailures,
     * repeatCriterion, nominalIdentityError}`.
     * @param {Float64Array} original
     * @param {Float64Array} challenged
     * @param {Float64Array} t2
     * @param {Float64Array} q
     * @param {number} t2_limit
     * @param {number} q_limit
     * @returns {ValidationOut}
     */
    summarize(original, challenged, t2, q, t2_limit, q_limit) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(original, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(challenged, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(t2, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(q, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            wasm.challengeplan_summarize(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, t2_limit, q_limit);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ClassOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_classoutput_free(ptr >>> 0, 1));
/**
 * One prediction pass of k-NN or discriminant analysis: `labels` (indices
 * into the classes), `probabilities` (rows x classes), and for discriminant
 * analysis `decision` (log posterior up to a constant) and `distances`
 * (squared Mahalanobis), rows x classes.
 */
export class ClassOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ClassOutput.prototype);
        obj.__wbg_ptr = ptr;
        ClassOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ClassOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_classoutput_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get probabilities() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classoutput_probabilities(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get labels() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classoutput_labels(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get decision() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classoutput_decision(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get distances() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classoutput_distances(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ClassScreenRunFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_classscreenrun_free(ptr >>> 0, 1));
/**
 * The screening of a list of pipelines followed by PLS-DA (screenPLSDA):
 * as [`ScreenRun`], with class labels (a JSON list) for responses.
 */
export class ClassScreenRun {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ClassScreenRunFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_classscreenrun_free(ptr, 0);
    }
    /**
     * Held-out classes (by place) of pipeline `k` with its `c`-th count, as
     * positions in `classes` (empty when that count failed).
     * @param {number} k
     * @param {number} c
     * @returns {Uint32Array}
     */
    predictions(k, c) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classscreenrun_predictions(retptr, this.__wbg_ptr, k, c);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numEvaluated() {
        const ret = wasm.classscreenrun_numEvaluated(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {string} pipelines_json
     * @param {string} labels_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Uint32Array} fold_ids
     * @param {Float64Array} components
     * @param {boolean} scale
     * @param {number} algorithm
     * @param {Float64Array} weights
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Uint32Array} splits
     */
    constructor(pipelines_json, labels_json, x, rows, cols, axis, fold_ids, components, scale, algorithm, weights, groups, nuisance, shapes, splits) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(pipelines_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            const ptr10 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
            const len10 = WASM_VECTOR_LEN;
            wasm.classscreenrun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5, scale, algorithm, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            ClassScreenRunFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Evaluate the next pipeline; false once all are done.
     * @returns {boolean}
     */
    step() {
        const ret = wasm.classscreenrun_step(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * The sorted classes, as JSON.
     * @returns {string}
     */
    get classes() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classscreenrun_classes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Pipeline `k`: numVariables, support and per count { status,
     * errorId, errorMessage, metrics..., foldErrors }.
     * @param {number} k
     * @returns {string}
     */
    outcome(k) {
        let deferred2_0;
        let deferred2_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.classscreenrun_outcome(retptr, this.__wbg_ptr, k);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            var ptr1 = r0;
            var len1 = r1;
            if (r3) {
                ptr1 = 0; len1 = 0;
                throw takeObject(r2);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred2_0, deferred2_1, 1);
        }
    }
}

const ClsModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_clsmodel_free(ptr >>> 0, 1));
/**
 * A fitted `patworks.regression.CLS`.
 */
export class ClsModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ClsModel.prototype);
        obj.__wbg_ptr = ptr;
        ClsModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ClsModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_clsmodel_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get components() {
        const ret = wasm.clsmodel_components(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Concentrations of the calibration spectra.
     * @returns {MixtureOutput}
     */
    calibration() {
        const ret = wasm.clsmodel_calibration(this.__wbg_ptr);
        return MixtureOutput.__wrap(ret);
    }
    /**
     * "fixed" or "estimated".
     * @returns {string}
     */
    get spectraSource() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.clsmodel_spectraSource(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * "iot": the singular-value ratio checked at fit; NaN otherwise.
     * @returns {number}
     */
    get conditionRatio() {
        const ret = wasm.clsmodel_conditionRatio(this.__wbg_ptr);
        return ret;
    }
    /**
     * Fit on `x` (rows x cols) with calibration concentrations `c` (rows x
     * cCols, cCols 0 = none) or the fixed library `pure` (pureRows x cols,
     * pureRows 0 = none). Options: algorithm, nonnegativeComponents,
     * stepwiseConfidence, tolerance, maxIterations, estimateScale,
     * conditionTolerance.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} c
     * @param {number} c_cols
     * @param {Float64Array} pure
     * @param {number} pure_rows
     * @param {string} options_json
     * @returns {ClsModel}
     */
    static fit(x, rows, cols, c, c_cols, pure, pure_rows, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(c, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(pure, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.clsmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, c_cols, ptr2, len2, pure_rows, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ClsModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get columns() {
        const ret = wasm.clsmodel_columns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Concentrations of new spectra (rows x columns).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {MixtureOutput}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.clsmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return MixtureOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The k x cols library used for prediction (row-major).
     * @returns {Float64Array}
     */
    get spectra() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.clsmodel_spectra(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ConformalCalibrationFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_conformalcalibration_free(ptr >>> 0, 1));
/**
 * The calibration of a split conformal model (`fitCalibration` after the
 * point model's predictions).
 */
export class ConformalCalibration {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ConformalCalibrationFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_conformalcalibration_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get scoreColumns() {
        const ret = wasm.conformalcalibration_scoreColumns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `method` "marginal" or "joint"; responses row-major with `q` columns;
     * `groups` a 0-based code per calibration row, or empty.
     * @param {string} method
     * @param {Float64Array} y_train
     * @param {Float64Array} y_cal
     * @param {Float64Array} predicted
     * @param {number} q
     * @param {Uint32Array} groups
     */
    constructor(method, y_train, y_cal, predicted, q, groups) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(method, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y_train, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y_cal, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(predicted, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            wasm.conformalcalibration_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, q, ptr4, len4);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            ConformalCalibrationFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get count() {
        const ret = wasm.conformalcalibration_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get scale() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.conformalcalibration_scale(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Sorted scores, row-major (count x columns).
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.conformalcalibration_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {boolean}
     */
    get grouped() {
        const ret = wasm.conformalcalibration_grouped(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * `[rank, unbounded, quantiles..., widths...]` at `coverage`.
     * @param {number} coverage
     * @returns {Float64Array}
     */
    quantile(coverage) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.conformalcalibration_quantile(retptr, this.__wbg_ptr, coverage);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const CosmicRayGroupFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_cosmicraygroup_free(ptr >>> 0, 1));
/**
 * One group of repeat scans compared.
 */
export class CosmicRayGroup {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(CosmicRayGroup.prototype);
        obj.__wbg_ptr = ptr;
        CosmicRayGroupFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CosmicRayGroupFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_cosmicraygroup_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get replacements() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cosmicraygroup_replacements(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `{ reason, scans: [{ scale, offset, offsetFitted, noiseRatio,
     * mismatch, review }], events: [{ scan, first, last, peak, peakScore,
     * repairFirst, repairLast, reason, donors }] }`, NaN as null. `review`
     * counts channels. Of a scan that does not follow its group only the
     * highest events are listed, unless it is `detail`.
     * @returns {string}
     */
    get facts() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cosmicraygroup_facts(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Of the scan asked for with `detail`.
     * @returns {Float64Array}
     */
    get limit() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cosmicraygroup_limit(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get score() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cosmicraygroup_score(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `x` holds the `m` scans of the group one after the other, in the
     * order that decides ties. `detail` is the scan to report on every
     * channel, or -1.
     * @param {Float64Array} x
     * @param {number} m
     * @param {number} p
     * @param {string} options
     * @param {number} detail
     * @returns {CosmicRayGroup}
     */
    static repair(x, m, p, options, detail) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(options, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.cosmicraygroup_repair(retptr, ptr0, len0, m, p, ptr1, len1, detail);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return CosmicRayGroup.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The scan, channel, donor and number of donors of every repaired
     * value: four lists, one after the other.
     * @returns {Uint32Array}
     */
    get changes() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.cosmicraygroup_changes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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

const DesignPlannerFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_designplanner_free(ptr >>> 0, 1));
/**
 * `design`: the constructor does everything before the D-optimal search
 * (the constraint is called there and nowhere else), `step` the search in
 * portions, `finish` the rest. The other families need no steps.
 */
export class DesignPlanner {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DesignPlannerFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_designplanner_free(ptr, 0);
    }
    /**
     * `forced` and `candidates`: physical settings, empty for none.
     * @param {string} schema
     * @param {string} options
     * @param {Float64Array} forced
     * @param {Float64Array} candidates
     * @param {any | null} [constraint]
     */
    constructor(schema, options, forced, candidates, constraint) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(schema, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(options, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(forced, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(candidates, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            wasm.designplanner_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, isLikeNone(constraint) ? 0 : addHeapObject(constraint));
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            DesignPlannerFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * About `work` multiply-adds of the search; true when it is finished.
     * The plan does not depend on the size of the steps.
     * @param {number} work
     * @returns {boolean}
     */
    step(work) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.designplanner_step(retptr, this.__wbg_ptr, work);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return r0 !== 0;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The plan as JSON; its settings are then in `values`.
     * @returns {string}
     */
    finish() {
        let deferred2_0;
        let deferred2_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.designplanner_finish(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            var ptr1 = r0;
            var len1 = r1;
            if (r3) {
                ptr1 = 0; len1 = 0;
                throw takeObject(r2);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * After `finish`, once: the physical, then the coded settings, each runs
     * x factors.
     * @returns {Float64Array}
     */
    values() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.designplanner_values(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Share of the starts that are finished, 0 to 1.
     * @returns {number}
     */
    progress() {
        const ret = wasm.designplanner_progress(this.__wbg_ptr);
        return ret;
    }
}

const DesignSpaceRunFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_designspacerun_free(ptr >>> 0, 1));
/**
 * `designSpaceMC`: `new` checks and prepares, `step` draws, `finish` sums up.
 */
export class DesignSpaceRun {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DesignSpaceRunFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_designspacerun_free(ptr, 0);
    }
    /**
     * `models`: a JSON list (see `surface_model`); `specs`: lower and upper
     * limit of each response, infinite for none.
     * @param {string} models
     * @param {Float64Array} specs
     * @param {string} options
     */
    constructor(models, specs, options) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(models, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(specs, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(options, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.designspacerun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            DesignSpaceRunFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `draws` more draws (at least one); true when all are made. The result
     * does not depend on the size of the steps.
     * @param {number} draws
     * @returns {boolean}
     */
    step(draws) {
        const ret = wasm.designspacerun_step(this.__wbg_ptr, draws);
        return ret !== 0;
    }
    /**
     * Everything but the grids as JSON; the grids are then in `values`.
     * @returns {string}
     */
    finish() {
        let deferred2_0;
        let deferred2_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.designspacerun_finish(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            var ptr1 = r0;
            var len1 = r1;
            if (r3) {
                ptr1 = 0; len1 = 0;
                throw takeObject(r2);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * After `finish`, once, for the grid's rows (second factor fastest): the joint
     * probability; inside the design space; feasible; then row by row the
     * marginal probabilities, mean predictions and their SD (one column per
     * response) and the settings (one per factor).
     * @returns {Float64Array}
     */
    values() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.designspacerun_values(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Finished draws over all draws.
     * @returns {number}
     */
    progress() {
        const ret = wasm.designspacerun_progress(this.__wbg_ptr);
        return ret;
    }
}

const DetectorNoiseFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_detectornoise_free(ptr >>> 0, 1));
/**
 * Detector gain and read variance.
 */
export class DetectorNoise {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(DetectorNoise.prototype);
        obj.__wbg_ptr = ptr;
        DetectorNoiseFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DetectorNoiseFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_detectornoise_free(ptr, 0);
    }
    /**
     * `groups` gives each row its group from 0; `dark` is empty for none,
     * `read_variance` NaN to fit it.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Uint32Array} groups
     * @param {Float64Array} dark
     * @param {number} read_variance
     * @param {number} threshold
     * @param {number} saturation_level
     * @returns {DetectorNoise}
     */
    static photonTransfer(x, rows, cols, groups, dark, read_variance, threshold, saturation_level) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(dark, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            wasm.detectornoise_photonTransfer(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, read_variance, threshold, saturation_level);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return DetectorNoise.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {number} threshold
     * @param {number} saturation_level
     * @returns {DetectorNoise}
     */
    static darks(x, rows, cols, threshold, saturation_level) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.detectornoise_darks(retptr, ptr0, len0, rows, cols, threshold, saturation_level);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return DetectorNoise.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {string}
     */
    get facts() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.detectornoise_facts(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get level() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.detectornoise_level(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get fitted() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.detectornoise_fitted(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Why each point was left out: `[[point, reason], ...]` of the others.
     * @returns {string}
     */
    get reasons() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.detectornoise_reasons(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get variance() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.detectornoise_variance(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get meanDark() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.detectornoise_meanDark(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const DiscriminantModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_discriminantmodel_free(ptr >>> 0, 1));
/**
 * Fitted discriminant analysis. Port of
 * `patworks.classification.DiscriminantAnalysis`.
 */
export class DiscriminantModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(DiscriminantModel.prototype);
        obj.__wbg_ptr = ptr;
        DiscriminantModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DiscriminantModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_discriminantmodel_free(ptr, 0);
    }
    /**
     * Linear only: variables x classes coefficients, row-major (empty for
     * quadratic).
     * @returns {Float64Array}
     */
    get coefficients() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_coefficients(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x classes posterior probabilities.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predictProba(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.discriminantmodel_predictProba(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get logDeterminants() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_logDeterminants(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x classes log posterior up to a common constant.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    decisionFunction(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.discriminantmodel_decisionFunction(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x classes squared Mahalanobis distances to the class means.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    squaredMahalanobis(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.discriminantmodel_squaredMahalanobis(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get appliedRegularization() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_appliedRegularization(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `kind`: "linear" or "quadratic"; `priors_json`: "\"empirical\"",
     * "\"uniform\"" or a JSON list of positive numbers, one per sorted class.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} labels_json
     * @param {string} kind
     * @param {number} pooling
     * @param {number} regularization
     * @param {string} priors_json
     * @returns {DiscriminantModel}
     */
    static fit(x, rows, cols, labels_json, kind, pooling, regularization, priors_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(kind, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(priors_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.discriminantmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, pooling, regularization, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return DiscriminantModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Classes x variables means, row-major.
     * @returns {Float64Array}
     */
    get means() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_means(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get priors() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_priors(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {string}
     */
    get classes() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_classes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The class of the largest posterior (index into `classes`).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Uint32Array}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.discriminantmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Labels, posteriors, decision values and squared Mahalanobis
     * distances from one pass.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ClassOutput}
     */
    classify(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.discriminantmodel_classify(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ClassOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Linear only: one constant per class (empty for quadratic).
     * @returns {Float64Array}
     */
    get constants() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.discriminantmodel_constants(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ExportProgramFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_exportprogram_free(ptr >>> 0, 1));
/**
 * An exportable calibration and, once `setDomain` has run, its limits.
 */
export class ExportProgram {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ExportProgram.prototype);
        obj.__wbg_ptr = ptr;
        ExportProgramFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExportProgramFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_exportprogram_free(ptr, 0);
    }
    /**
     * A kernel model, `machine` its `portable()` (which may come from another
     * module), behind the fitted preprocessing `stages` on raw rows of `width`
     * values; or the models of several responses, one after another, as one.
     * `classes`: the labels of a classifier as a JSON list of texts,
     * else null.
     * @param {Float64Array} stages
     * @param {number} width
     * @param {Float64Array} machine
     * @param {string} classes
     * @returns {ExportProgram}
     */
    static ofMachine(stages, width, machine, classes) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(machine, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(classes, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.exportprogram_ofMachine(retptr, ptr0, len0, width, ptr1, len1, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {boolean}
     */
    get acceptsMissing() {
        const ret = wasm.exportprogram_acceptsMissing(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * The outputs of the exported arithmetic on each row, one for each
     * response; NaN where it refuses the row.
     * @param {Float64Array} x
     * @returns {Float64Array}
     */
    run(x) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.exportprogram_run(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Let the program check the axis of each row: `axis` and its `unit` (none
     * without one) as the calibration had them, and whether other orders of
     * the channels are put right.
     * @param {Float64Array} axis
     * @param {string | null | undefined} unit
     * @param {number} tolerance
     * @param {boolean} reorder
     */
    align(axis, unit, tolerance, reorder) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            var ptr1 = isLikeNone(unit) ? 0 : passStringToWasm0(unit, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            var len1 = WASM_VECTOR_LEN;
            wasm.exportprogram_align(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1, tolerance, reorder);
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
     * As `exportCheck` of the other models, with what the engine said of the
     * calibration rows, `engine`, row by row.
     * @param {Float64Array} input
     * @param {Float64Array} raw
     * @param {number} rows
     * @param {Float64Array} engine
     * @param {number} abs_tol
     * @param {number} rel_tol
     */
    check(input, raw, rows, engine, abs_tol, rel_tol) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(input, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(engine, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            wasm.exportprogram_check(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1, rows, ptr2, len2, abs_tol, rel_tol);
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
     * The exported outputs, T², Q and leverage of each row; NaN where the
     * program refuses the row. Empty without limits.
     * @param {Float64Array} x
     * @returns {Float64Array}
     */
    assess(x) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.exportprogram_assess(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The limits as JSON, "null" without them.
     * @returns {string}
     */
    get domain() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.exportprogram_domain(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The Python module's text.
     * @returns {string}
     */
    python() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.exportprogram_python(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The fitted preprocessing `stages` alone, on raw rows of `width` values.
     * @param {Float64Array} stages
     * @param {number} width
     * @returns {ExportProgram}
     */
    static ofSteps(stages, width) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.exportprogram_ofSteps(retptr, ptr0, len0, width);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `verify.py` for `rows` reference rows.
     * @param {number} rows
     * @param {number} abs_tol
     * @param {number} rel_tol
     * @returns {string}
     */
    verifier(rows, abs_tol, rel_tol) {
        let deferred2_0;
        let deferred2_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.exportprogram_verifier(retptr, this.__wbg_ptr, rows, abs_tol, rel_tol);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            var ptr1 = r0;
            var len1 = r1;
            if (r3) {
                ptr1 = 0; len1 = 0;
                throw takeObject(r2);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Ten verification columns per probe.
     * @returns {Float64Array}
     */
    get reference() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.exportprogram_reference(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const GappedPlsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gappedpls_free(ptr >>> 0, 1));
/**
 * r" `patworks.regression.PLS` of one response with its missing values.
 */
export class GappedPls {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(GappedPls.prototype);
        obj.__wbg_ptr = ptr;
        GappedPlsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GappedPlsFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gappedpls_free(ptr, 0);
    }
    /**
     * A x rows predictions, row `a` with `a + 1` components (the scores of a
     * row with gaps estimated anew for every count).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    predictAll(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls_predictAll(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A model fitted without these options: "pmp" works, "tsr" is refused
     * for rows with gaps.
     * @param {PlsModel} model
     * @returns {GappedPls}
     */
    static of(model) {
        _assertClass(model, PlsModel);
        const ret = wasm.gappedpls_of(model.__wbg_ptr);
        return GappedPls.__wrap(ret);
    }
    /**
     * Fit `num_components` latent variables; `algorithm` as
     * `PlsModel.fitAlgorithm`, `options_json` with `missingX`,
     * `maxIterations`, `tolerance` and `storeCovariance`.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {boolean} scale
     * @param {string} algorithm
     * @param {string} options_json
     * @returns {GappedPls}
     */
    static fit(x, y, rows, cols, num_components, scale, algorithm, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(algorithm, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.gappedpls_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, num_components, scale, ptr2, len2, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return GappedPls.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The plain model, for `PlsModel.fromState` in the start module.
     * @returns {Float64Array}
     */
    state() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls_state(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * One prediction per row, with all components.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    predict(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The report of the imputation as JSON; "null" without missingX "em".
     * @returns {string}
     */
    imputation() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls_imputation(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Rows x A scores, rows x p reconstruction, rows x p residuals
     * (NaN at gaps), rows Q over the observed variables.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    diagnostics(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The warning `patworks:missing:NotConverged`, or "". `step` names
     * the model's place in a pipeline and `place` the fit.
     * @param {string} step
     * @param {string} place
     * @returns {string}
     */
    notConverged(step, place) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(step, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(place, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls_notConverged(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred3_0 = r0;
            deferred3_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * PATworks' CovarianceFactor, p x r row-major, from an SVD at
     * each call; empty when the model keeps no covariance.
     * @returns {Float64Array}
     */
    covarianceFactor() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls_covarianceFactor(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The calibration spectra with their gaps imputed, rows x p
     * row-major; empty when the model keeps no covariance.
     * @returns {Float64Array}
     */
    get completed() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls_completed(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x A scores.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    transform(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const GappedPls2Finalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gappedpls2_free(ptr >>> 0, 1));
/**
 * r" `patworks.regression.PLS` of several responses with its missing values.
 */
export class GappedPls2 {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(GappedPls2.prototype);
        obj.__wbg_ptr = ptr;
        GappedPls2Finalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GappedPls2Finalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gappedpls2_free(ptr, 0);
    }
    /**
     * A blocks of rows x responses predictions, block `a` with `a + 1`
     * components, as `GappedPls.predictAll`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    predictAll(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls2_predictAll(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A model fitted without these options, as `GappedPls.of`.
     * @param {Pls2Model} model
     * @returns {GappedPls2}
     */
    static of(model) {
        _assertClass(model, Pls2Model);
        const ret = wasm.gappedpls2_of(model.__wbg_ptr);
        return GappedPls2.__wrap(ret);
    }
    /**
     * Fit the rows x `responses` matrix `y` (row-major); `algorithm` as
     * PATworks' option.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} y
     * @param {number} responses
     * @param {number} num_components
     * @param {boolean} scale
     * @param {string} algorithm
     * @param {string} options_json
     * @returns {GappedPls2}
     */
    static fit(x, rows, cols, y, responses, num_components, scale, algorithm, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(algorithm, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.gappedpls2_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, responses, num_components, scale, ptr2, len2, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return GappedPls2.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The plain model.
     * @returns {Pls2Model}
     */
    plain() {
        const ret = wasm.gappedpls2_plain(this.__wbg_ptr);
        return Pls2Model.__wrap(ret);
    }
    /**
     * Rows x responses predictions with all components.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    predict(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls2_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The report of the imputation as JSON; "null" without missingX "em".
     * @returns {string}
     */
    imputation() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls2_imputation(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Rows x A scores, rows x p reconstruction, rows x p residuals
     * (NaN at gaps), rows Q over the observed variables.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    diagnostics(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls2_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The warning `patworks:missing:NotConverged`, or "". `step` names
     * the model's place in a pipeline and `place` the fit.
     * @param {string} step
     * @param {string} place
     * @returns {string}
     */
    notConverged(step, place) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(step, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(place, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls2_notConverged(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred3_0 = r0;
            deferred3_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * PATworks' CovarianceFactor, p x r row-major, from an SVD at
     * each call; empty when the model keeps no covariance.
     * @returns {Float64Array}
     */
    covarianceFactor() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls2_covarianceFactor(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The calibration spectra with their gaps imputed, rows x p
     * row-major; empty when the model keeps no covariance.
     * @returns {Float64Array}
     */
    get completed() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedpls2_completed(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x A scores.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    transform(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedpls2_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const GappedPlsdaFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gappedplsda_free(ptr >>> 0, 1));
/**
 * r" `patworks.classification.PLSDA` with its missing values.
 */
export class GappedPlsda {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(GappedPlsda.prototype);
        obj.__wbg_ptr = ptr;
        GappedPlsdaFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GappedPlsdaFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gappedplsda_free(ptr, 0);
    }
    /**
     * The report of the imputation as JSON; "null" without missingX "em".
     * @returns {string}
     */
    imputation() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedplsda_imputation(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Rows x A scores, rows x p reconstruction, rows x p residuals
     * (NaN at gaps), rows Q over the observed variables.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    diagnostics(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedplsda_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The warning `patworks:missing:NotConverged`, or "". `step` names
     * the model's place in a pipeline and `place` the fit.
     * @param {string} step
     * @param {string} place
     * @returns {string}
     */
    notConverged(step, place) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(step, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(place, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedplsda_notConverged(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred3_0 = r0;
            deferred3_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * PATworks' CovarianceFactor, p x r row-major, from an SVD at
     * each call; empty when the model keeps no covariance.
     * @returns {Float64Array}
     */
    covarianceFactor() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedplsda_covarianceFactor(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The calibration spectra with their gaps imputed, rows x p
     * row-major; empty when the model keeps no covariance.
     * @returns {Float64Array}
     */
    get completed() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.gappedplsda_completed(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x A scores.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    transform(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedplsda_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x classes softmax of minus the centroid distances.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    predictProba(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedplsda_predictProba(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Minus the distances (rows x classes), or d1 - d2 (rows x 1) with two
     * classes.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    decisionFunction(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedplsda_decisionFunction(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A model fitted without these options, as `GappedPls.of`.
     * @param {PlsdaModel} model
     * @returns {GappedPlsda}
     */
    static of(model) {
        _assertClass(model, PlsdaModel);
        const ret = wasm.gappedplsda_of(model.__wbg_ptr);
        return GappedPlsda.__wrap(ret);
    }
    /**
     * Fit the class labels `labels_json`; the other arguments as
     * `PlsdaModel.fit`, and `options_json` as `GappedPls.fit`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} labels_json
     * @param {number} num_components
     * @param {boolean} scale
     * @param {number} algorithm_number
     * @param {string} options_json
     * @returns {GappedPlsda}
     */
    static fit(x, rows, cols, labels_json, num_components, scale, algorithm_number, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.gappedplsda_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, num_components, scale, algorithm_number, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return GappedPlsda.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The plain model.
     * @returns {PlsdaModel}
     */
    plain() {
        const ret = wasm.gappedplsda_plain(this.__wbg_ptr);
        return PlsdaModel.__wrap(ret);
    }
    /**
     * The nearest class of every row (index into `classes`), as numbers.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    predict(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.gappedplsda_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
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
     * Candidate `k`'s held-out predictions (empty when it failed): in row
     * order, or split after split for a list of splits.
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
     * `candidates_json`: a JSON array of candidates (see `candidate`);
     * `splits`: a list of splits (see `folds_of`), empty for `fold_ids`.
     * @param {string} candidates_json
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Uint32Array} fold_ids
     * @param {Uint32Array} splits
     */
    constructor(candidates_json, x, y, rows, cols, axis, fold_ids, splits) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(candidates_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            wasm.gridsearchrun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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

const GroupCenterModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_groupcentermodel_free(ptr >>> 0, 1));
/**
 * A fitted GroupCenter.
 */
export class GroupCenterModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(GroupCenterModel.prototype);
        obj.__wbg_ptr = ptr;
        GroupCenterModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GroupCenterModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_groupcentermodel_free(ptr, 0);
    }
    /**
     * One row per group, row-major.
     * @returns {Float64Array}
     */
    get groupMeans() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.groupcentermodel_groupMeans(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The sorted distinct calibration groups, as JSON.
     * @returns {string}
     */
    get groupNames() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.groupcentermodel_groupNames(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get groupCounts() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.groupcentermodel_groupCounts(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @param {Float64Array} y
     * @param {number} rows
     * @param {string} labels_json
     * @returns {Float64Array}
     */
    inverseTransform(y, rows, labels_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.groupcentermodel_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `options_json`: `{ mode, pooledScale, unseenGroup }`; `labels_json`:
     * one group label (number or text) per row.
     * @param {string} options_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} labels_json
     * @returns {GroupCenterModel}
     */
    static fit(options_json, x, rows, cols, labels_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.groupcentermodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return GroupCenterModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get scale() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.groupcentermodel_scale(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The options, resolved, as JSON.
     * @returns {string}
     */
    get options() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.groupcentermodel_options(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get centroid() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.groupcentermodel_centroid(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `labels_json`: the rows' labels, or "" for none.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} labels_json
     * @returns {Float64Array}
     */
    transform(x, rows, labels_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.groupcentermodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const HampelPointsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_hampelpoints_free(ptr >>> 0, 1));
/**
 * The points the Hampel filter replaces, by the same function as the step.
 */
export class HampelPoints {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(HampelPoints.prototype);
        obj.__wbg_ptr = ptr;
        HampelPointsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        HampelPointsFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_hampelpoints_free(ptr, 0);
    }
    /**
     * Row and column of each point, in turn.
     * @returns {Uint32Array}
     */
    get at() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.hampelpoints_at(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `x` row-major with `cols` columns; the window is odd and at least 3.
     * @param {Float64Array} x
     * @param {number} cols
     * @param {number} window
     * @param {number} threshold
     * @param {number} min_deviation
     * @returns {HampelPoints}
     */
    static find(x, cols, window, threshold, min_deviation) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.hampelpoints_find(retptr, ptr0, len0, cols, window, threshold, min_deviation);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return HampelPoints.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Local median and robust standard deviation of each point, in turn.
     * @returns {Float64Array}
     */
    get values() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.hampelpoints_values(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ImputerModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_imputermodel_free(ptr >>> 0, 1));
/**
 * A fitted FittedImputer.
 */
export class ImputerModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ImputerModel.prototype);
        obj.__wbg_ptr = ptr;
        ImputerModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ImputerModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_imputermodel_free(ptr, 0);
    }
    /**
     * The fill value of each column (empty for "interpolate").
     * @returns {Float64Array}
     */
    get statistics() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.imputermodel_statistics(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get missingCounts() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.imputermodel_missingCounts(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `options_json`: `{ strategy, allMissing, fillValue }`; NaN marks a
     * missing value; `axis` (empty for none) for "interpolate".
     * @param {string} options_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @returns {ImputerModel}
     */
    static fit(options_json, x, rows, cols, axis) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            wasm.imputermodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ImputerModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The options, resolved, as JSON.
     * @returns {string}
     */
    get options() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.imputermodel_options(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} axis
     * @returns {Float64Array}
     */
    transform(x, rows, axis) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.imputermodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const KnnModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_knnmodel_free(ptr >>> 0, 1));
/**
 * Fitted k-NN classifier. Port of `patworks.classification.KNN`.
 */
export class KnnModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(KnnModel.prototype);
        obj.__wbg_ptr = ptr;
        KnnModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        KnnModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_knnmodel_free(ptr, 0);
    }
    /**
     * Rows x classes weighted vote shares.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predictProba(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.knnmodel_predictProba(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {KnnNeighbors}
     */
    findNeighbors(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.knnmodel_findNeighbors(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return KnnNeighbors.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get appliedRegularization() {
        const ret = wasm.knnmodel_appliedRegularization(this.__wbg_ptr);
        return ret;
    }
    /**
     * Store the calibration rows in the distance space. `distance`:
     * "euclidean", "cosine" or "mahalanobis"; `weight`: "equal", "inverse"
     * or "squaredinverse".
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} labels_json
     * @param {number} neighbors
     * @param {string} distance
     * @param {string} weight
     * @param {boolean} scale
     * @param {number} regularization
     * @returns {KnnModel}
     */
    static fit(x, rows, cols, labels_json, neighbors, distance, weight, scale, regularization) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(distance, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(weight, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.knnmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, neighbors, ptr2, len2, ptr3, len3, scale, regularization);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return KnnModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {string}
     */
    get classes() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.knnmodel_classes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The class of every row (index into `classes`).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Uint32Array}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.knnmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Labels and vote shares from one neighbour search.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ClassOutput}
     */
    classify(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.knnmodel_classify(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ClassOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const KnnNeighborsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_knnneighbors_free(ptr >>> 0, 1));
/**
 * Neighbours of rows: `index` (rows x k, 0-based calibration rows, nearest
 * first) and `distance`.
 */
export class KnnNeighbors {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(KnnNeighbors.prototype);
        obj.__wbg_ptr = ptr;
        KnnNeighborsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        KnnNeighborsFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_knnneighbors_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get k() {
        const ret = wasm.knnneighbors_k(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get index() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.knnneighbors_index(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get distance() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.knnneighbors_distance(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const KnnRegressorModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_knnregressormodel_free(ptr >>> 0, 1));
/**
 * Fitted k-NN regressor. Port of `patworks.regression.KNN`.
 */
export class KnnRegressorModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(KnnRegressorModel.prototype);
        obj.__wbg_ptr = ptr;
        KnnRegressorModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        KnnRegressorModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_knnregressormodel_free(ptr, 0);
    }
    /**
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {KnnNeighbors}
     */
    findNeighbors(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.knnregressormodel_findNeighbors(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return KnnNeighbors.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get appliedRegularization() {
        const ret = wasm.knnregressormodel_appliedRegularization(this.__wbg_ptr);
        return ret;
    }
    /**
     * `y`: rows x `responses`, row-major.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} responses
     * @param {number} neighbors
     * @param {string} distance
     * @param {string} weight
     * @param {boolean} scale
     * @param {number} regularization
     * @returns {KnnRegressorModel}
     */
    static fit(x, y, rows, cols, responses, neighbors, distance, weight, scale, regularization) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(distance, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(weight, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.knnregressormodel_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, responses, neighbors, ptr2, len2, ptr3, len3, scale, regularization);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return KnnRegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Rows x responses predictions, row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.knnregressormodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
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
            const ptr0 = passArrayF64ToWasm0(design, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(samples, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(temperature, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(extrapolation, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(temperature, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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

const McrModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mcrmodel_free(ptr >>> 0, 1));
/**
 * A fitted `patworks.decomposition.MCR`.
 */
export class McrModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(McrModel.prototype);
        obj.__wbg_ptr = ptr;
        McrModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        McrModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mcrmodel_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get components() {
        const ret = wasm.mcrmodel_components(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * rows x k concentrations of the fitted spectra.
     * @returns {Float64Array}
     */
    get calibrationConcentrations() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mcrmodel_calibrationConcentrations(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Resolve `x` (rows x cols). Options: numComponents,
     * concentrationNonnegative, spectrumNonnegative (a boolean or one per
     * component), closure, closureTotal, maxIterations, tolerance, seed,
     * numStarts. `initial` (initialRows 0 = random starts) and `known`
     * (knownRows 0 = none; NaN entries free) are k x cols.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} options_json
     * @param {Float64Array} initial
     * @param {number} initial_rows
     * @param {Float64Array} known
     * @param {number} known_rows
     * @returns {McrModel}
     */
    static fit(x, rows, cols, options_json, initial, initial_rows, known, known_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(initial, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(known, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            wasm.mcrmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, initial_rows, ptr3, len3, known_rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return McrModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get columns() {
        const ret = wasm.mcrmodel_columns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The run as JSON: objectiveHistory, normalizedObjectiveHistory,
     * numIterations, converged, terminationReason, startObjectives,
     * normalizedStartObjectives, selectedStart (0-based), rejectedObjective
     * (the normalised objective of the step the rule rejected, or null).
     * @returns {string}
     */
    get history() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mcrmodel_history(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Concentrations of new spectra with the resolved spectra fixed.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {MixtureOutput}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.mcrmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return MixtureOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * k x cols resolved spectra.
     * @returns {Float64Array}
     */
    get spectra() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mcrmodel_spectra(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const MixtureOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mixtureoutput_free(ptr >>> 0, 1));
/**
 * Concentrations and residuals of a mixture model for some spectra.
 */
export class MixtureOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MixtureOutput.prototype);
        obj.__wbg_ptr = ptr;
        MixtureOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MixtureOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mixtureoutput_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get components() {
        const ret = wasm.mixtureoutput_components(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * CLS EstimateScale: rows with no positive scale (their fractions are NaN).
     * @returns {number}
     */
    get zeroScale() {
        const ret = wasm.mixtureoutput_zeroScale(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get qResiduals() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_qResiduals(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * rows x components, row-major.
     * @returns {Float64Array}
     */
    get concentrations() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_concentrations(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get reconstruction() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_reconstruction(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * PACLS: coefficients of the added shapes (rows x augmentationColumns).
     * @returns {Float64Array}
     */
    get augmentationScores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_augmentationScores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get augmentationColumns() {
        const ret = wasm.mixtureoutput_augmentationColumns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * CLS: the fitted scale per row (ones unless EstimateScale); else empty.
     * @returns {Float64Array}
     */
    get scale() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_scale(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * CLS: 1 where a component is selected (rows x components); else empty.
     * @returns {Uint8Array}
     */
    get selected() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_selected(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get residuals() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mixtureoutput_residuals(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(state, wasm.__wbindgen_export_0);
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
     * `limitOfDetection` of this model on its calibration spectra `z`
     * (after the preprocessing) and references `y`; options as JSON
     * (`multiplier` (null: from alpha and beta), `alpha`, `beta`,
     * `loqFactor`, `spectralVariance`, `responseVariance`, `legacy`);
     * blank spectra (preprocessed, `blank_rows` rows; 0 for none),
     * cross-validated predictions (empty for none), a test set's
     * references and predictions (`has_test`).
     * @param {Float64Array} z
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} y
     * @param {string} options_json
     * @param {Float64Array} blank
     * @param {number} blank_rows
     * @param {Float64Array} cv
     * @param {Float64Array} test_y
     * @param {Float64Array} test_pred
     * @param {boolean} has_test
     * @returns {Packed}
     */
    limitOfDetection(z, rows, cols, y, options_json, blank, blank_rows, cv, test_y, test_pred, has_test) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(z, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(blank, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(cv, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(test_y, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(test_pred, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            wasm.mlrmodel_limitOfDetection(retptr, this.__wbg_ptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3, blank_rows, ptr4, len4, ptr5, len5, ptr6, len6, has_test);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Packed.__wrap(r0);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.mlrmodel_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
     * Refuse `program` unless it computes what this model does on
     * the calibration rows: `raw` unprocessed, `input` as model
     * input.
     * @param {ExportProgram} program
     * @param {Float64Array} input
     * @param {Float64Array} raw
     * @param {number} rows
     * @param {number} abs_tol
     * @param {number} rel_tol
     */
    exportCheck(program, input, raw, rows, abs_tol, rel_tol) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(input, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.mlrmodel_exportCheck(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, ptr1, len1, rows, abs_tol, rel_tol);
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
     * This model behind the fitted preprocessing `stages` (empty:
     * none) on raw rows of `width` values.
     * @param {Float64Array} stages
     * @param {number} width
     * @returns {ExportProgram}
     */
    exportProgram(stages, width) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.mlrmodel_exportProgram(retptr, this.__wbg_ptr, ptr0, len0, width);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The model for `ExportProgram.ofMachine`: of several responses,
     * that of one of them.
     * @returns {Float64Array}
     */
    portable() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.mlrmodel_portable(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ModelsOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_modelsoutput_free(ptr >>> 0, 1));
/**
 * A packed result (layout: see the function that made it).
 */
export class ModelsOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ModelsOutput.prototype);
        obj.__wbg_ptr = ptr;
        ModelsOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ModelsOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_modelsoutput_free(ptr, 0);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const MultiwayPcaModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_multiwaypcamodel_free(ptr >>> 0, 1));
/**
 * A fitted `patworks.multiway.MultiwayPCA`.
 */
export class MultiwayPcaModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(MultiwayPcaModel.prototype);
        obj.__wbg_ptr = ptr;
        MultiwayPcaModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MultiwayPcaModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_multiwaypcamodel_free(ptr, 0);
    }
    /**
     * A x (unfolded variables) loadings, row-major (PATworks' Loadings').
     * @returns {Float64Array}
     */
    get components() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.multiwaypcamodel_components(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get modeOrder() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.multiwaypcamodel_modeOrder(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `[Hotelling T2 (n), Q residuals (n)]`.
     * @param {Float64Array} data
     * @param {Float64Array} shape
     * @returns {Float64Array}
     */
    diagnostics(data, shape) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(shape, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.multiwaypcamodel_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numSamples() {
        const ret = wasm.multiwaypcamodel_numSamples(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get featureShape() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.multiwaypcamodel_featureShape(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get trainingScores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.multiwaypcamodel_trainingScores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The C-order array rebuilt from scores (rows x A).
     * @param {Float64Array} scores
     * @param {number} rows
     * @returns {Float64Array}
     */
    inverseTransform(scores, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.multiwaypcamodel_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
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
            wasm.multiwaypcamodel_explainedVariance(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.multiwaypcamodel_explainedVarianceRatio(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Fit on C-order `data` of `shape`; SampleMode 1-based.
     * @param {Float64Array} data
     * @param {Float64Array} shape
     * @param {number} num_components
     * @param {number} sample_mode
     * @returns {MultiwayPcaModel}
     */
    static fit(data, shape, num_components, sample_mode) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(shape, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.multiwaypcamodel_fit(retptr, ptr0, len0, ptr1, len1, num_components, sample_mode);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return MultiwayPcaModel.__wrap(r0);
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
            wasm.multiwaypcamodel_mean(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numModes() {
        const ret = wasm.multiwaypcamodel_numModes(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Scores (samples x A, row-major) of new samples.
     * @param {Float64Array} data
     * @param {Float64Array} shape
     * @returns {Float64Array}
     */
    transform(data, shape) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(data, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(shape, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.multiwaypcamodel_transform(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const NormalizationReportFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_normalizationreport_free(ptr >>> 0, 1));
/**
 * The report of one step of a preprocessing chain (see
 * `normalization::report_for_steps`). Divisors, band sets and the
 * normalised scans as typed arrays (NaN kept); the text columns as JSON.
 */
export class NormalizationReport {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(NormalizationReport.prototype);
        obj.__wbg_ptr = ptr;
        NormalizationReportFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        NormalizationReportFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_normalizationreport_free(ptr, 0);
    }
    /**
     * @returns {Float64Array}
     */
    get rawDivisor() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_rawDivisor(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The normalised scans, row-major (NaN where rejected).
     * @returns {Float64Array}
     */
    get transformed() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_transformed(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get scaledSpread() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_scaledSpread(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The step's input axis (after the steps before it), empty without one.
     * @returns {Float64Array}
     */
    get axis() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_axis(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `steps_json`: the chain; fitted on `calibration` (rows x cols, with
     * `calibration_axis`, empty for none); the scans `x` (rows x cols, `axis`)
     * carried through the steps before `step` (0-based).
     * @param {string} steps_json
     * @param {Float64Array} calibration
     * @param {number} calibration_rows
     * @param {Float64Array} calibration_axis
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {number} step
     * @param {number} low
     * @param {number} high
     * @returns {NormalizationReport}
     */
    static compute(steps_json, calibration, calibration_rows, calibration_axis, x, rows, cols, axis, step, low, high) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(calibration, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(calibration_axis, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            wasm.normalizationreport_compute(retptr, ptr0, len0, ptr1, len1, calibration_rows, ptr2, len2, ptr3, len3, rows, cols, ptr4, len4, step, low, high);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return NormalizationReport.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `{ method, action: [...], reason: [...], bandSets: [{ indices, weights }],
     * inputColumns }` (indices of the step's input, 0-based; inputColumns:
     * the scans' columns the step's input holds).
     * @returns {string}
     */
    details() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_details(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get divisor() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_divisor(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * 1-based band set of each scan, 0 for a rejected non-finite scan.
     * @returns {Uint32Array}
     */
    get bandSet() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_bandSet(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * CenteredVectorNormalizer's and VSN's amplitude and scaled spread (empty otherwise).
     * @returns {Float64Array}
     */
    get amplitude() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.normalizationreport_amplitude(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const OrthogonalFilterFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_orthogonalfilter_free(ptr >>> 0, 1));
/**
 * One orthogonal filter fitted on its own, as PATworks' `fit(OBJ, X, Y,
 * Metadata=M)`: `y` rows x `yCols` (0 columns for none), `groups` one code
 * per row (empty for none).
 */
export class OrthogonalFilter {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(OrthogonalFilter.prototype);
        obj.__wbg_ptr = ptr;
        OrthogonalFilterFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        OrthogonalFilterFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_orthogonalfilter_free(ptr, 0);
    }
    /**
     * @param {string} step_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} y
     * @param {number} y_cols
     * @param {Uint32Array} groups
     * @returns {OrthogonalFilter}
     */
    static fit(step_json, x, rows, cols, y, y_cols, groups) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(step_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            wasm.orthogonalfilter_fit(retptr, ptr0, len0, ptr1, len1, rows, cols, ptr2, len2, y_cols, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return OrthogonalFilter.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Every fitted property as JSON (`FittedFilter::to_json` with the
     * calibration scores and means).
     * @returns {string}
     */
    get info() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.orthogonalfilter_info(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Rows of any width: another width than the fitted one is refused
     * (`patworks:estimator:FeatureMismatch`).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.orthogonalfilter_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PackedFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_packed_free(ptr >>> 0, 1));
/**
 * A packed result (see the module notes).
 */
export class Packed {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(Packed.prototype);
        obj.__wbg_ptr = ptr;
        PackedFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PackedFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_packed_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get text() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.packed_text(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get numbers() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.packed_numbers(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PaclsModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_paclsmodel_free(ptr >>> 0, 1));
/**
 * A fitted `patworks.regression.PACLS`.
 */
export class PaclsModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PaclsModel.prototype);
        obj.__wbg_ptr = ptr;
        PaclsModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PaclsModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_paclsmodel_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get components() {
        const ret = wasm.paclsmodel_components(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get conditionRatio() {
        const ret = wasm.paclsmodel_conditionRatio(this.__wbg_ptr);
        return ret;
    }
    /**
     * Shapes from the calibration residuals (rows x columns).
     * @returns {Float64Array}
     */
    get residualShapes() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.paclsmodel_residualShapes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Supplied shapes after reduction (rows x columns).
     * @returns {Float64Array}
     */
    get suppliedAugmentation() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.paclsmodel_suppliedAugmentation(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get residualSingularValues() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.paclsmodel_residualSingularValues(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Whether residualSingularValues holds all min(n, p) values.
     * @returns {boolean}
     */
    get residualSingularValuesComplete() {
        const ret = wasm.paclsmodel_residualSingularValuesComplete(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Fit with calibration spectra `x` (rows 0 = none), concentrations `c`
     * (cCols 0 = none), the fixed library `pure` (pureRows 0 = none) and
     * the shapes `augmentation` (augRows 0 = none). Options:
     * numAugmentationComponents (0 = all rows as given),
     * numResidualComponents, conditionTolerance.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} c
     * @param {number} c_cols
     * @param {Float64Array} pure
     * @param {number} pure_rows
     * @param {Float64Array} augmentation
     * @param {number} augmentation_rows
     * @param {string} options_json
     * @returns {PaclsModel}
     */
    static fit(x, rows, cols, c, c_cols, pure, pure_rows, augmentation, augmentation_rows, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(c, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(pure, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(augmentation, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            wasm.paclsmodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, c_cols, ptr2, len2, pure_rows, ptr3, len3, augmentation_rows, ptr4, len4);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PaclsModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get columns() {
        const ret = wasm.paclsmodel_columns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Concentrations of `x` (rows x columns); `extra` (extraRows 0 = none)
     * adds shapes for this call (PATworks' predict Augmentation=Q).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} extra
     * @param {number} extra_rows
     * @returns {MixtureOutput}
     */
    predict(x, rows, extra, extra_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(extra, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.paclsmodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, extra_rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return MixtureOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get spectra() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.paclsmodel_spectra(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * PATworks warning ids raised by fit, as JSON.
     * @returns {string}
     */
    get warnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.paclsmodel_warnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
}

const PcaEstimatorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_pcaestimator_free(ptr >>> 0, 1));
/**
 * `patworks.decomposition.PCA`, fitted.
 */
export class PcaEstimator {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(PcaEstimator.prototype);
        obj.__wbg_ptr = ptr;
        PcaEstimatorFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PcaEstimatorFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_pcaestimator_free(ptr, 0);
    }
    /**
     * A x p principal axes, row-major.
     * @returns {Float64Array}
     */
    get components() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcaestimator_components(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Numbers: rows x A scores, rows x p reconstruction, rows x p residuals
     * (NaN at gaps), rows Q, rows T². Codes `[ill-conditioned]`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @returns {ModelsOutput}
     */
    diagnostics(x, rows, missing) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcaestimator_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The limits of T², Q and DModX with Q and DModX from the rows `x`:
     * see `ModelLimits::numbers`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {boolean} mean_centered
     * @param {number} confidence
     * @returns {Float64Array}
     */
    outlierLimits(x, rows, mean_centered, confidence) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcaestimator_outlierLimits(retptr, this.__wbg_ptr, ptr0, len0, rows, mean_centered, confidence);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p x r covariance factor, row-major (empty when not stored).
     * @returns {Float64Array}
     */
    get covarianceFactor() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcaestimator_covarianceFactor(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Spectra from scores (rows x A, whitened when `whiten`).
     * @param {Float64Array} scores
     * @param {number} rows
     * @returns {Float64Array}
     */
    inverseTransform(scores, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcaestimator_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * modelContributions of complete rows (the layout of
     * `PlsModel.modelContributions`).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ModelsOutput}
     */
    modelContributions(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcaestimator_modelContributions(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Fit on the rows of `x` (NaN only with missingX "em"). Options (JSON):
     * `numComponents` (number, or null for all), `whiten`, `solver`,
     * `storeCovariance`, `missingX` ("error" or "em"), `maxIterations`,
     * `tolerance`.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} options_json
     * @returns {PcaEstimator}
     */
    static fit(x, rows, cols, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcaestimator_fit(retptr, ptr0, len0, rows, cols, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PcaEstimator.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * This model once more, for an export that outlives `free()`.
     * @returns {PcaEstimator}
     */
    copy() {
        const ret = wasm.pcaestimator_copy(this.__wbg_ptr);
        return PcaEstimator.__wrap(ret);
    }
    /**
     * n x A calibration scores (never whitened), row-major.
     * @returns {Float64Array}
     */
    get scores() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcaestimator_scores(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * JSON of the fitted properties (PATworks' names in camelCase).
     * @returns {string}
     */
    details() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcaestimator_details(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Scores (whitened when `whiten`; `latent` true for the raw ones) of
     * the rows of `x`; `missing` "", "error", "tsr" or "pmp". Numbers: rows
     * x A; codes `[1]` when some row needed the minimum-norm estimate.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {string} missing
     * @param {boolean} latent
     * @returns {ModelsOutput}
     */
    transform(x, rows, missing, latent) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(missing, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcaestimator_transform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, latent);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ModelsOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Refuse `program` unless it computes what this model does on
     * the calibration rows: `raw` unprocessed, `input` as model
     * input.
     * @param {ExportProgram} program
     * @param {Float64Array} input
     * @param {Float64Array} raw
     * @param {number} rows
     * @param {number} abs_tol
     * @param {number} rel_tol
     */
    exportCheck(program, input, raw, rows, abs_tol, rel_tol) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(input, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcaestimator_exportCheck(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, ptr1, len1, rows, abs_tol, rel_tol);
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
     * This model behind the fitted preprocessing `stages` (empty:
     * none) on raw rows of `width` values.
     * @param {Float64Array} stages
     * @param {number} width
     * @returns {ExportProgram}
     */
    exportProgram(stages, width) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcaestimator_exportProgram(retptr, this.__wbg_ptr, ptr0, len0, width);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Give `program` the limits of the calibration rows `x` and
     * the verification columns of `probes` (both model input); T2
     * and Q as `percentile` of those rows, or else the limits of a
     * new sample.
     * @param {ExportProgram} program
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} confidence
     * @param {boolean} percentile
     * @param {Float64Array} probes
     * @param {number} probe_rows
     */
    exportDomain(program, x, rows, confidence, percentile, probes, probe_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(probes, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcaestimator_exportDomain(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, rows, confidence, percentile, ptr1, len1, probe_rows);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            wasm.pcaestimator_latentDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, test_rows, ptr2, len2, validation_rows, ptr3, len3, confidence);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            var ptr1 = isLikeNone(solver) ? 0 : passStringToWasm0(solver, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(state, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `limitOfDetection` of this model on its calibration spectra `z`
     * (after the preprocessing) and references `y`; options as JSON
     * (`multiplier` (null: from alpha and beta), `alpha`, `beta`,
     * `loqFactor`, `spectralVariance`, `responseVariance`, `legacy`);
     * blank spectra (preprocessed, `blank_rows` rows; 0 for none),
     * cross-validated predictions (empty for none), a test set's
     * references and predictions (`has_test`).
     * @param {Float64Array} z
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} y
     * @param {string} options_json
     * @param {Float64Array} blank
     * @param {number} blank_rows
     * @param {Float64Array} cv
     * @param {Float64Array} test_y
     * @param {Float64Array} test_pred
     * @param {boolean} has_test
     * @returns {Packed}
     */
    limitOfDetection(z, rows, cols, y, options_json, blank, blank_rows, cv, test_y, test_pred, has_test) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(z, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(blank, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(cv, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(test_y, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(test_pred, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            wasm.pcrmodel_limitOfDetection(retptr, this.__wbg_ptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3, blank_rows, ptr4, len4, ptr5, len5, ptr6, len6, has_test);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Packed.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Refuse `program` unless it computes what this model does on
     * the calibration rows: `raw` unprocessed, `input` as model
     * input.
     * @param {ExportProgram} program
     * @param {Float64Array} input
     * @param {Float64Array} raw
     * @param {number} rows
     * @param {number} abs_tol
     * @param {number} rel_tol
     */
    exportCheck(program, input, raw, rows, abs_tol, rel_tol) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(input, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcrmodel_exportCheck(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, ptr1, len1, rows, abs_tol, rel_tol);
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
     * This model behind the fitted preprocessing `stages` (empty:
     * none) on raw rows of `width` values.
     * @param {Float64Array} stages
     * @param {number} width
     * @returns {ExportProgram}
     */
    exportProgram(stages, width) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcrmodel_exportProgram(retptr, this.__wbg_ptr, ptr0, len0, width);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.pcrmodel_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
     * modelContributions of a PCR read as the PCA of its X (see `PlsModel`).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ValidationOut}
     */
    modelContributions(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pcrmodel_modelContributions(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The model for `ExportProgram.ofMachine`: of several responses,
     * that of one of them.
     * @returns {Float64Array}
     */
    portable() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_portable(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    sampleDiagnostics(x, rows, y, other, other_rows, other_y, confidence, response, refit, steps_json, raw, raw_cols, axis, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.pcrmodel_sampleDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence, response, refit, ptr4, len4, ptr5, len5, raw_cols, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
     * PATworks' `ScoreCoefficients`: A values, the regression of the
     * centred response on the scores.
     * @returns {Float64Array}
     */
    scoreCoefficients() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pcrmodel_scoreCoefficients(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Give `program` the limits of the calibration rows `x` and
     * the verification columns of `probes` (both model input); T2
     * and Q as `percentile` of those rows, or else the limits of a
     * new sample.
     * @param {ExportProgram} program
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} confidence
     * @param {boolean} percentile
     * @param {Float64Array} probes
     * @param {number} probe_rows
     */
    exportDomain(program, x, rows, confidence, percentile, probes, probe_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(probes, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.pcrmodel_exportDomain(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, rows, confidence, percentile, ptr1, len1, probe_rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            if (r1) {
                throw takeObject(r0);
            }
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
            const ptr0 = passArray32ToWasm0(blocks, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            const ptr0 = passArrayF64ToWasm0(rows, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(windows, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(polarity, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(min_prominence, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passStringToWasm0(names, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
 * Fitted PLS of one or more responses. Port of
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
     * The most independent rows that `coef` can have.
     * @returns {number}
     */
    get coefficientRank() {
        const ret = wasm.pls2model_coefficientRank(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `PlsModel.selectivityRatio`, on the coefficients of all responses
     * together.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} threshold
     * @param {boolean} center
     * @returns {FeatureScores}
     */
    selectivityRatio(x, rows, threshold, center) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_selectivityRatio(retptr, this.__wbg_ptr, ptr0, len0, rows, threshold, center);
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
     * Components extracted before the PATworks stopping rule fired.
     * @returns {number}
     */
    get maxStableComponents() {
        const ret = wasm.pls2model_maxStableComponents(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fit `num_components` latent variables of the rows x `responses`
     * matrix `y` on the rows of `x`; `algorithm` is 1 or 2 (IKPLS), 3
     * (SIMPLS) or 4 (DSPLS).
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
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
     * `PlsModel.vip`, pooled over the responses.
     * @param {number} threshold
     * @returns {FeatureScores}
     */
    vip(threshold) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_vip(retptr, this.__wbg_ptr, threshold);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As `PlsModel.limitOfDetection`, a list with one result for each of
     * `responses` (places from 0). `y`, `cv`, `test_y` and `test_pred` have
     * a column for every response of the model, row by row; the option
     * `responseVariance` is a number, or a list with one for each of them.
     * @param {Float64Array} z
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Uint32Array} responses
     * @param {string} options_json
     * @param {Float64Array} blank
     * @param {number} blank_rows
     * @param {Float64Array} cv
     * @param {Float64Array} test_y
     * @param {Float64Array} test_pred
     * @param {boolean} has_test
     * @returns {Packed}
     */
    limitsOfDetection(z, rows, y, responses, options_json, blank, blank_rows, cv, test_y, test_pred, has_test) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(z, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArray32ToWasm0(responses, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(blank, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(cv, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(test_y, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArrayF64ToWasm0(test_pred, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            wasm.pls2model_limitsOfDetection(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, blank_rows, ptr5, len5, ptr6, len6, ptr7, len7, has_test);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Packed.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As that of `PlsModel`, of the rows x q responses `y`; the response
     * loadings are q x k.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {string} mode
     * @returns {ValidationOut}
     */
    innerRelations(x, rows, y, components, mode) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(mode, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.pls2model_innerRelations(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As that of `PlsModel`: it reads the spectra alone.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ValidationOut}
     */
    modelContributions(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_modelContributions(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Refuse `program` unless it computes what this model does on
     * the calibration rows: `raw` unprocessed, `input` as model
     * input.
     * @param {ExportProgram} program
     * @param {Float64Array} input
     * @param {Float64Array} raw
     * @param {number} rows
     * @param {number} abs_tol
     * @param {number} rel_tol
     */
    exportCheck(program, input, raw, rows, abs_tol, rel_tol) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(input, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.pls2model_exportCheck(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, ptr1, len1, rows, abs_tol, rel_tol);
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
     * This model behind the fitted preprocessing `stages` (empty:
     * none) on raw rows of `width` values.
     * @param {Float64Array} stages
     * @param {number} width
     * @returns {ExportProgram}
     */
    exportProgram(stages, width) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_exportProgram(retptr, this.__wbg_ptr, ptr0, len0, width);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The second output of `PLS.transform`: n x A scores of the
     * n x q responses `y`, NaN for a row with a NaN.
     * @param {Float64Array} y
     * @returns {Float64Array}
     */
    responseScores(y) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_responseScores(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Its second output: the responses (of a PLS-DA the class
     * indicators), n x q, from response scores.
     * @param {Float64Array} scores
     * @param {number} columns
     * @returns {Float64Array}
     */
    inverseResponses(scores, columns) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_inverseResponses(retptr, this.__wbg_ptr, ptr0, len0, columns);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PLS.inverseTransform`: the rows of the spectra as the model
     * takes them from n x `columns` scores, at most A.
     * @param {Float64Array} scores
     * @param {number} columns
     * @returns {Float64Array}
     */
    inverseTransform(scores, columns) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.pls2model_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, columns);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.pls2model_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
     * As that of `PlsModel`; the Y loadings are responses x A.
     * @returns {Float64Array}
     */
    latentState() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_latentState(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * p scales of X, ones without scaling.
     * @returns {Float64Array}
     */
    get xStd() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_xStd(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * q scales of the responses, ones without scaling.
     * @returns {Float64Array}
     */
    get yStd() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.pls2model_yStd(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    sampleDiagnostics(x, rows, y, other, other_rows, other_y, confidence, response, refit, steps_json, raw, raw_cols, axis, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.pls2model_sampleDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence, response, refit, ptr4, len4, ptr5, len5, raw_cols, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
     * Give `program` the limits of the calibration rows `x` and
     * the verification columns of `probes` (both model input); T2
     * and Q as `percentile` of those rows, or else the limits of a
     * new sample.
     * @param {ExportProgram} program
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} confidence
     * @param {boolean} percentile
     * @param {Float64Array} probes
     * @param {number} probe_rows
     */
    exportDomain(program, x, rows, confidence, percentile, probes, probe_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(probes, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.pls2model_exportDomain(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, rows, confidence, percentile, ptr1, len1, probe_rows);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_0);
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
     * The fitted model as numbers, for `fromState` in another module.
     * @returns {Float64Array}
     */
    state() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_state(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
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
     * The model `state()` describes, the same bit for bit.
     * @param {Float64Array} state
     * @returns {PlsModel}
     */
    static fromState(state) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(state, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
     * `limitOfDetection` of this model on its calibration spectra `z`
     * (after the preprocessing) and references `y`; options as JSON
     * (`multiplier` (null: from alpha and beta), `alpha`, `beta`,
     * `loqFactor`, `spectralVariance`, `responseVariance`, `legacy`);
     * blank spectra (preprocessed, `blank_rows` rows; 0 for none),
     * cross-validated predictions (empty for none), a test set's
     * references and predictions (`has_test`).
     * @param {Float64Array} z
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} y
     * @param {string} options_json
     * @param {Float64Array} blank
     * @param {number} blank_rows
     * @param {Float64Array} cv
     * @param {Float64Array} test_y
     * @param {Float64Array} test_pred
     * @param {boolean} has_test
     * @returns {Packed}
     */
    limitOfDetection(z, rows, cols, y, options_json, blank, blank_rows, cv, test_y, test_pred, has_test) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(z, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(blank, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(cv, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(test_y, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(test_pred, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            wasm.plsmodel_limitOfDetection(retptr, this.__wbg_ptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, ptr3, len3, blank_rows, ptr4, len4, ptr5, len5, ptr6, len6, has_test);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return Packed.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Refuse `program` unless it computes what this model does on
     * the calibration rows: `raw` unprocessed, `input` as model
     * input.
     * @param {ExportProgram} program
     * @param {Float64Array} input
     * @param {Float64Array} raw
     * @param {number} rows
     * @param {number} abs_tol
     * @param {number} rel_tol
     */
    exportCheck(program, input, raw, rows, abs_tol, rel_tol) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(input, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.plsmodel_exportCheck(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, ptr1, len1, rows, abs_tol, rel_tol);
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
     * This model behind the fitted preprocessing `stages` (empty:
     * none) on raw rows of `width` values.
     * @param {Float64Array} stages
     * @param {number} width
     * @returns {ExportProgram}
     */
    exportProgram(stages, width) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(stages, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_exportProgram(retptr, this.__wbg_ptr, ptr0, len0, width);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ExportProgram.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * plsInnerRelations of the model-input rows `x` with observed `y`;
     * `components` 1-based (empty: all); `mode` "deflated",
     * "unit-direction", "direct-scores" or "projection". Numbers: `[n, k,
     * total, mapResidual]`, k components, n x k X scores, n x k Y scores, k
     * response loadings, n x k residual SS before, n x k after. Codes: k
     * valid flags.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {string} mode
     * @returns {ValidationOut}
     */
    innerRelations(x, rows, y, components, mode) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(mode, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.plsmodel_innerRelations(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * modelContributions of the model-input rows `x` (see [`ValidationOut`]).
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ValidationOut}
     */
    modelContributions(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_modelContributions(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The model's X weights (p x A), rotations (p x A), Y loadings (A) and
     * calibration scores (n x A), and its explained variance ratios:
     * numbers `[n, p, A]` then those blocks in that order, then A X and A Y
     * ratios, and the p means and scales of X.
     * @returns {Float64Array}
     */
    latentState() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsmodel_latentState(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Fit with PATworks' `Algorithm`: "ikpls1" (as `fit`), "ikpls2",
     * "simpls" or "dspls" (also 1 or 2 as text). The start module rebuilds
     * the model from `state()` with `fromState`.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} num_components
     * @param {boolean} scale
     * @param {string} algorithm
     * @returns {PlsModel}
     */
    static fitAlgorithm(x, y, rows, cols, num_components, scale, algorithm) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(algorithm, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.plsmodel_fitAlgorithm(retptr, ptr0, len0, ptr1, len1, rows, cols, num_components, scale, ptr2, len2);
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
     * The second output of `PLS.transform`: n x A scores of the
     * n x q responses `y`, NaN for a row with a NaN.
     * @param {Float64Array} y
     * @returns {Float64Array}
     */
    responseScores(y) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_responseScores(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Its second output: the responses (of a PLS-DA the class
     * indicators), n x q, from response scores.
     * @param {Float64Array} scores
     * @param {number} columns
     * @returns {Float64Array}
     */
    inverseResponses(scores, columns) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_inverseResponses(retptr, this.__wbg_ptr, ptr0, len0, columns);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PLS.inverseTransform`: the rows of the spectra as the model
     * takes them from n x `columns` scores, at most A.
     * @param {Float64Array} scores
     * @param {number} columns
     * @returns {Float64Array}
     */
    inverseTransform(scores, columns) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsmodel_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, columns);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    regressionInfluence(x, rows, y, components, detector, threshold, refit, steps_json, raw, raw_cols, axis, refit_rows, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(refit_rows, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.plsmodel_regressionInfluence(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, detector, threshold, refit, ptr3, len3, ptr4, len4, raw_cols, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(test, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(validation, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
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
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Float64Array | null} [learned]
     * @returns {Diagnostics}
     */
    sampleDiagnostics(x, rows, y, other, other_rows, other_y, confidence, response, refit, steps_json, raw, raw_cols, axis, groups, nuisance, shapes, learned) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(raw, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            var ptr10 = isLikeNone(learned) ? 0 : passArrayF64ToWasm0(learned, wasm.__wbindgen_export_0);
            var len10 = WASM_VECTOR_LEN;
            wasm.plsmodel_sampleDiagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, other_rows, ptr3, len3, confidence, response, refit, ptr4, len4, ptr5, len5, raw_cols, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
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
     * Give `program` the limits of the calibration rows `x` and
     * the verification columns of `probes` (both model input); T2
     * and Q as `percentile` of those rows, or else the limits of a
     * new sample.
     * @param {ExportProgram} program
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} confidence
     * @param {boolean} percentile
     * @param {Float64Array} probes
     * @param {number} probe_rows
     */
    exportDomain(program, x, rows, confidence, percentile, probes, probe_rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(program, ExportProgram);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(probes, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.plsmodel_exportDomain(retptr, this.__wbg_ptr, program.__wbg_ptr, ptr0, len0, rows, confidence, percentile, ptr1, len1, probe_rows);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(other_y, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Share of the variance of the class indicators explained by each component.
     * @returns {Float64Array}
     */
    get explainedY() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_explainedY(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
     * The rank of `coef`: at most classes - 1 and the stable components.
     * @returns {number}
     */
    get coefficientRank() {
        const ret = wasm.plsdamodel_coefficientRank(this.__wbg_ptr);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PlsModel.selectivityRatio`, on the coefficients of all classes together.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} threshold
     * @param {boolean} center
     * @returns {FeatureScores}
     */
    selectivityRatio(x, rows, threshold, center) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_selectivityRatio(retptr, this.__wbg_ptr, ptr0, len0, rows, threshold, center);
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
     * Components x rows: entry `a * rows + i` is the class of row `i`
     * with `a + 1` components.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Uint32Array}
     */
    predictClassPath(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
     * `PlsModel.vip`, pooled over the classes.
     * @param {number} threshold
     * @returns {FeatureScores}
     */
    vip(threshold) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_vip(retptr, this.__wbg_ptr, threshold);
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
     * Classes x variables coefficients of the class indicators, row-major.
     * @returns {Float64Array}
     */
    get coef() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_coef(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As `PlsModel.outliers`: the statistics are of the spectra alone.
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(other, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.plsdamodel_outliers(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, other_rows, confidence);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As that of `PlsModel`, of the PLS of the class indicators.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {ValidationOut}
     */
    modelContributions(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_modelContributions(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return ValidationOut.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The second output of `PLS.transform`: n x A scores of the
     * n x q responses `y`, NaN for a row with a NaN.
     * @param {Float64Array} y
     * @returns {Float64Array}
     */
    responseScores(y) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_responseScores(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Its second output: the responses (of a PLS-DA the class
     * indicators), n x q, from response scores.
     * @param {Float64Array} scores
     * @param {number} columns
     * @returns {Float64Array}
     */
    inverseResponses(scores, columns) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_inverseResponses(retptr, this.__wbg_ptr, ptr0, len0, columns);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PLS.inverseTransform`: the rows of the spectra as the model
     * takes them from n x `columns` scores, at most A.
     * @param {Float64Array} scores
     * @param {number} columns
     * @returns {Float64Array}
     */
    inverseTransform(scores, columns) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(scores, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.plsdamodel_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, columns);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As that of `PlsModel`; the Y loadings are classes x A.
     * @returns {Float64Array}
     */
    latentState() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_latentState(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Of the class indicators: prediction = row . coef + intercept.
     * @returns {Float64Array}
     */
    get intercept() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.plsdamodel_intercept(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
     * @param {Uint32Array} splits
     */
    constructor(steps_json, model, x, rows, cols, axis, fold_ids, components, fit_intercept, scale, splits) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(model, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            wasm.preparedcvrun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, components, fit_intercept, scale, ptr5, len5);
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
     * Held-out predictions of `y` with the model's components, as
     * `GridSearchRun.predictions` orders them.
     * @param {Float64Array} y
     * @returns {Float64Array}
     */
    run(y) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(source, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(source_y, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(basis, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const PropagationPlanFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_propagationplan_free(ptr >>> 0, 1));
/**
 * A propagation study: perturbed copies drawn in order, then the summary.
 */
export class PropagationPlan {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PropagationPlanFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_propagationplan_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get copiesPerBatch() {
        const ret = wasm.propagationplan_copiesPerBatch(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} options_json
     */
    constructor(x, rows, cols, options_json) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            wasm.propagationplan_new(retptr, ptr0, len0, rows, cols, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            PropagationPlanFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Copies of each study, in the order of `stages`.
     * @returns {Float64Array}
     */
    get copies() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.propagationplan_copies(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The studies in draw order: "total", then the decomposition studies.
     * @returns {string[]}
     */
    get stages() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.propagationplan_stages(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayJsValueFromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The next `count` copies of study `stage`, stacked (count * N rows, row-major).
     * @param {number} stage
     * @param {number} count
     * @returns {Float64Array}
     */
    perturbed(stage, count) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.propagationplan_perturbed(retptr, this.__wbg_ptr, stage, count);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The summary as JSON. `nominal`: N x q; `draws`: every study's
     * predictions concatenated in stage order, copy-major (copy c's N x q
     * block at c N q within its study).
     * @param {Float64Array} nominal
     * @param {number} q
     * @param {Float64Array} draws
     * @returns {string}
     */
    summarize(nominal, q, draws) {
        let deferred4_0;
        let deferred4_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(nominal, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(draws, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.propagationplan_summarize(retptr, this.__wbg_ptr, ptr0, len0, q, ptr1, len1);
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
            wasm.__wbindgen_export_1(deferred4_0, deferred4_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(reference, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.packed_numbers(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.packed_text(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
}

const RegressorModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_regressormodel_free(ptr >>> 0, 1));
/**
 * A fitted regressor of this group.
 */
export class RegressorModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(RegressorModel.prototype);
        obj.__wbg_ptr = ptr;
        RegressorModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RegressorModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_regressormodel_free(ptr, 0);
    }
    /**
     * DomainInvariantPLS on source rows (with responses) and target rows.
     * @param {Float64Array} source
     * @param {Float64Array} y
     * @param {number} source_rows
     * @param {number} cols
     * @param {Float64Array} target
     * @param {number} target_rows
     * @param {number} components
     * @param {number} regularization
     * @returns {RegressorModel}
     */
    static fitDiPls(source, y, source_rows, cols, target, target_rows, components, regularization) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(source, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(target, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            wasm.regressormodel_fitDiPls(retptr, ptr0, len0, ptr1, len1, source_rows, cols, ptr2, len2, target_rows, components, regularization);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * LocallyWeightedPLS; `neighbors` and `localization` may be Infinity,
     * `global_components` NaN is "as components". `y` as for KernelPLS.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} components
     * @param {number} neighbors
     * @param {number} localization
     * @param {string} distance_space
     * @param {string} distance
     * @param {number} global_components
     * @param {boolean} scale
     * @param {number | null} [responses]
     * @returns {RegressorModel}
     */
    static fitLwPls(x, y, rows, cols, components, neighbors, localization, distance_space, distance, global_components, scale, responses) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(distance_space, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(distance, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.regressormodel_fitLwPls(retptr, ptr0, len0, ptr1, len1, rows, cols, components, neighbors, localization, ptr2, len2, ptr3, len3, global_components, scale, !isLikeNone(responses), isLikeNone(responses) ? 0 : responses);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * SPORT: each view's contribution, row-major rows x views; `x` as in `predict`.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    contributions(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.regressormodel_contributions(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * LocallyWeightedPLS: predictions with the neighbours (0-based), their
     * weights, the effective number of neighbours and the components used.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {string}
     */
    localDetails(x, rows) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.regressormodel_localDetails(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
            wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * KernelPLS; `kernel_scale` NaN is "auto". `y` holds `responses` values
     * a row (one unless given).
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} components
     * @param {string} kernel
     * @param {number} kernel_scale
     * @param {number} degree_value
     * @param {number} offset
     * @param {boolean} scale
     * @param {number | null} [responses]
     * @returns {RegressorModel}
     */
    static fitKernelPls(x, y, rows, cols, components, kernel, kernel_scale, degree_value, offset, scale, responses) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(kernel, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.regressormodel_fitKernelPls(retptr, ptr0, len0, ptr1, len1, rows, cols, components, ptr2, len2, kernel_scale, degree_value, offset, scale, !isLikeNone(responses), isLikeNone(responses) ? 0 : responses);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Of an SBC the directions of the noise that it keeps, variables x
     * directions, row-major; else empty.
     * @returns {Float64Array}
     */
    get noiseLoadings() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.regressormodel_noiseLoadings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * DomainInvariantPLS: predictions centred on the target (or source) mean.
     * @param {Float64Array} x
     * @param {number} rows
     * @param {boolean} target
     * @returns {Float64Array}
     */
    predictDomain(x, rows, target) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.regressormodel_predictDomain(retptr, this.__wbg_ptr, ptr0, len0, rows, target);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The fitted model's properties as JSON (PATworks' names, camelCase).
     * @returns {string}
     */
    details() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.regressormodel_details(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * SBC on noise spectra (no responses).
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} analyte_spectrum
     * @param {number} num_noise_components
     * @param {number} regularization
     * @param {boolean} center
     * @param {boolean} scale
     * @param {number} concentration_offset
     * @returns {RegressorModel}
     */
    static fitSbc(x, rows, cols, analyte_spectrum, num_noise_components, regularization, center, scale, concentration_offset) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(analyte_spectrum, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.regressormodel_fitSbc(retptr, ptr0, len0, rows, cols, ptr1, len1, num_noise_components, regularization, center, scale, concentration_offset);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Predictions for row-major rows of the fitted width, every response of
     * a row beside each other. SPORT takes what its views make of the rows:
     * the blocks of those that were not skipped, one after the other.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    predict(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.regressormodel_predict(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * LSSVM: the model as the stages of an exported program, for
     * `ExportProgram.ofMachine`.
     * @returns {Float64Array}
     */
    portable() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.regressormodel_portable(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * HuberPLS on rows x cols spectra and one response.
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} components
     * @param {boolean} scale
     * @param {number} tuning_constant
     * @param {number} max_iterations
     * @param {number} tolerance
     * @returns {RegressorModel}
     */
    static fitHuber(x, y, rows, cols, components, scale, tuning_constant, max_iterations, tolerance) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.regressormodel_fitHuber(retptr, ptr0, len0, ptr1, len1, rows, cols, components, scale, tuning_constant, max_iterations, tolerance);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * LSSVM; `kernel_scale` NaN is "auto".
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {number} gamma
     * @param {string} kernel
     * @param {number} kernel_scale
     * @param {number} degree_value
     * @param {number} coef0
     * @param {boolean} scale
     * @param {number} cache_size_mb
     * @returns {RegressorModel}
     */
    static fitLssvm(x, y, rows, cols, gamma, kernel, kernel_scale, degree_value, coef0, scale, cache_size_mb) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(kernel, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len2 = WASM_VECTOR_LEN;
            wasm.regressormodel_fitLssvm(retptr, ptr0, len0, ptr1, len1, rows, cols, gamma, ptr2, len2, kernel_scale, degree_value, coef0, scale, cache_size_mb);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return RegressorModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Scores of new rows (HuberPLS, KernelPLS), row-major rows x components.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.regressormodel_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ScreenRunFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_screenrun_free(ptr >>> 0, 1));
/**
 * The screening of a list of pipelines (each a JSON list of steps,
 * selectors included) followed by PLS with every count of `components`, on
 * folds or, where `splits` is not empty, on that list (`folds_of`).
 * `y` may hold several responses, row by row, and the predictions then do.
 * `groups` are the rows' group codes (or none), sliced for every fold;
 * `nuisance` and `shapes` the filters' matrices (`{"$matrix": k}`).
 */
export class ScreenRun {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ScreenRunFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_screenrun_free(ptr, 0);
    }
    /**
     * Held-out predictions (by place, see `Folds`) of pipeline `k` with its `c`-th count
     * (empty when that count failed).
     * @param {number} k
     * @param {number} c
     * @returns {Float64Array}
     */
    predictions(k, c) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.screenrun_predictions(retptr, this.__wbg_ptr, k, c);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get numEvaluated() {
        const ret = wasm.classscreenrun_numEvaluated(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get numPipelines() {
        const ret = wasm.screenrun_numPipelines(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {string} pipelines_json
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Uint32Array} fold_ids
     * @param {Float64Array} components
     * @param {boolean} scale
     * @param {Float64Array} weights
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {Uint32Array} splits
     * @param {string} algorithm
     */
    constructor(pipelines_json, x, y, rows, cols, axis, fold_ids, components, scale, weights, groups, nuisance, shapes, splits, algorithm) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(pipelines_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(fold_ids, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArrayF64ToWasm0(weights, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            const ptr7 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len7 = WASM_VECTOR_LEN;
            const ptr8 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len8 = WASM_VECTOR_LEN;
            const ptr9 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len9 = WASM_VECTOR_LEN;
            const ptr10 = passArray32ToWasm0(splits, wasm.__wbindgen_export_0);
            const len10 = WASM_VECTOR_LEN;
            const ptr11 = passStringToWasm0(algorithm, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len11 = WASM_VECTOR_LEN;
            wasm.screenrun_new(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5, scale, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            ScreenRunFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Evaluate the next pipeline; false once all are done.
     * @returns {boolean}
     */
    step() {
        const ret = wasm.classscreenrun_step(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Pipeline `k`: numVariables, support and per count { status,
     * errorId, errorMessage, metrics..., foldRmse }.
     * @param {number} k
     * @returns {string}
     */
    outcome(k) {
        let deferred2_0;
        let deferred2_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.screenrun_outcome(retptr, this.__wbg_ptr, k);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            var ptr1 = r0;
            var len1 = r1;
            if (r3) {
                ptr1 = 0; len1 = 0;
                throw takeObject(r2);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred2_0, deferred2_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const SimcaModelFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_simcamodel_free(ptr >>> 0, 1));
/**
 * Fitted SIMCA classifier. Port of `patworks.classification.SIMCA`.
 */
export class SimcaModel {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SimcaModel.prototype);
        obj.__wbg_ptr = ptr;
        SimcaModelFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SimcaModelFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_simcamodel_free(ptr, 0);
    }
    /**
     * Q, T², their reduced forms, membership and the nearest class of rows.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {SimcaOutput}
     */
    diagnostics(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.simcamodel_diagnostics(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return SimcaOutput.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Fit one PCA per class. `components`: one count, or one per sorted
     * class; `rule`: "both", "q", "t2" or "combined".
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @param {string} labels_json
     * @param {Float64Array} components
     * @param {boolean} scale
     * @param {number} confidence
     * @param {string} rule
     * @returns {SimcaModel}
     */
    static fit(x, rows, cols, labels_json, components, scale, confidence, rule) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(labels_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(rule, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len3 = WASM_VECTOR_LEN;
            wasm.simcamodel_fit(retptr, ptr0, len0, rows, cols, ptr1, len1, ptr2, len2, scale, confidence, ptr3, len3);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return SimcaModel.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The class models as JSON: one object per class with numComponents,
     * requestedComponents, numericalRank, numSamples, qLimit, t2Limit,
     * qLimitMethod, mean, scale, eigenvalues, loadings (p x A, row-major),
     * xScores (n_k x A, row-major) and trainingQ.
     * @returns {string}
     */
    get models() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcamodel_models(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.simcamodel_classes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
}

const SimcaOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_simcaoutput_free(ptr >>> 0, 1));
/**
 * Diagnostics of rows against a SIMCA model (`diagnostics`): every matrix
 * rows x classes, row-major.
 */
export class SimcaOutput {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SimcaOutput.prototype);
        obj.__wbg_ptr = ptr;
        SimcaOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SimcaOutputFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_simcaoutput_free(ptr, 0);
    }
    /**
     * Rows x classes, 1 where the class model accepts the row.
     * @returns {Uint8Array}
     */
    get membership() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_membership(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get reducedT2() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_reducedT2(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.simcaoutput_q(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get t2() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_t2(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The strict label: the one accepting class, or -1 (no class or several).
     * @returns {Int32Array}
     */
    get strict() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_strict(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayI32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The nearest class of every row (index into the classes).
     * @returns {Uint32Array}
     */
    get nearest() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_nearest(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get qLimits() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_qLimits(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get reducedQ() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_reducedQ(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float64Array}
     */
    get t2Limits() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.simcaoutput_t2Limits(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const SmootherFitFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_smootherfit_free(ptr >>> 0, 1));
/**
 * One fitted step of the smoothers group.
 */
export class SmootherFit {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(SmootherFit.prototype);
        obj.__wbg_ptr = ptr;
        SmootherFitFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SmootherFitFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_smootherfit_free(ptr, 0);
    }
    /**
     * What the step learned, as JSON.
     * @returns {string}
     */
    get properties() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.smootherfit_properties(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get outputColumns() {
        const ret = wasm.smootherfit_outputColumns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Fit the step (a JSON step object) on `rows` x `cols` spectra with
     * their responses `y` (empty: none; `responses` values a row, one unless
     * given) and the data's axis (empty: none).
     * @param {string} step_json
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {number | null} [responses]
     * @returns {SmootherFit}
     */
    static fit(step_json, x, y, rows, cols, axis, responses) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(step_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            wasm.smootherfit_fit(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, !isLikeNone(responses), isLikeNone(responses) ? 0 : responses);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return SmootherFit.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Input columns (0-based) that reach the output; empty for band features.
     * @returns {Uint32Array}
     */
    get kept() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.smootherfit_kept(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The step with every option resolved, as JSON.
     * @returns {string}
     */
    get step() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.smootherfit_step(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The per-row details beside the result (baselines, noise levels and
     * thresholds, EISC parameters, path lengths, lambdas, band diagnostics)
     * as JSON.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {string}
     */
    details(x, rows) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.smootherfit_details(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
            wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Warnings of the fit, then of the last transform, as JSON text list.
     * @returns {string}
     */
    get warnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.smootherfit_warnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Apply to `rows` spectra of the calibration width; the warnings it
     * raised follow the fit's in `warnings` until the next call.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    transform(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.smootherfit_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const SportViewsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sportviews_free(ptr >>> 0, 1));
/**
 * SPORT while its views are fitted, one after the other, by the caller: a
 * view is any preprocessing, of this module or not. `finish` gives the model.
 */
export class SportViews {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SportViewsFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sportviews_free(ptr, 0);
    }
    /**
     * The next view's output for the calibration rows, row-major.
     * @param {Float64Array} x
     * @param {number} rows
     */
    add(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.sportviews_add(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
     * `components`: a count for each of the `views`.
     * @param {Float64Array} y
     * @param {Float64Array} components
     * @param {number} views
     */
    constructor(y, components, views) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(components, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.sportviews_new(retptr, ptr0, len0, ptr1, len1, views);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            this.__wbg_ptr = r0 >>> 0;
            SportViewsFinalization.register(this, this.__wbg_ptr, this);
            return this;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Whether the next view is to be fitted; if not it is skipped.
     * @returns {boolean}
     */
    wants() {
        const ret = wasm.sportviews_wants(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {RegressorModel}
     */
    finish() {
        const ptr = this.__destroy_into_raw();
        const ret = wasm.sportviews_finish(ptr);
        return RegressorModel.__wrap(ret);
    }
}

const SupervisedPreprocessorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_supervisedpreprocessor_free(ptr >>> 0, 1));
/**
 * A chain with selector steps or orthogonal filters fitted on calibration
 * rows and their responses; the same interface as `Preprocessor`. Fitted
 * by `SupervisedPreprocessor.fitGrouped` and cross-validated by
 * `crossValidateChainGrouped` (crate::orthogonal), the one binding family
 * for chains: group codes there are one per row, an empty array for none.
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
     * Fit a chain on calibration rows and their responses, with a group
     * code per row (`groups`, empty for none; any other length is
     * `patworks:preprocessing:SampleIDsSize`: what selectors with a
     * `GroupField` draw by, and the fitted rows' groups for GLSW
     * `Mode="grouped"` without `XExternal`) and the filters' nuisance
     * matrices (`nuisance`, `shapes`: see `nuisance_of`; both empty for
     * none). `y` holds `responses` values per row (1 when not given).
     * @param {string} steps_json
     * @param {Float64Array} x
     * @param {Float64Array} y
     * @param {number} rows
     * @param {number} cols
     * @param {Float64Array} axis
     * @param {Uint32Array} groups
     * @param {Float64Array} nuisance
     * @param {Uint32Array} shapes
     * @param {number | null} [responses]
     * @returns {SupervisedPreprocessor}
     */
    static fitGrouped(steps_json, x, y, rows, cols, axis, groups, nuisance, shapes, responses) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(steps_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArrayF64ToWasm0(axis, wasm.__wbindgen_export_0);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passArrayF64ToWasm0(nuisance, wasm.__wbindgen_export_0);
            const len5 = WASM_VECTOR_LEN;
            const ptr6 = passArray32ToWasm0(shapes, wasm.__wbindgen_export_0);
            const len6 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_fitGrouped(retptr, ptr0, len0, ptr1, len1, ptr2, len2, rows, cols, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, !isLikeNone(responses), isLikeNone(responses) ? 0 : responses);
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
     * The orthogonal filters' warnings only, as JSON `[{kind, id,
     * message}]` (what a fit reads; `filters` builds every property).
     * @returns {string}
     */
    get filterWarnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_filterWarnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * What every orthogonal filter learned, as JSON: branch, inputColumns
     * and inputNames (as in `selectors`) and the fitted properties
     * (`FittedFilter::to_json`).
     * @returns {string}
     */
    get filters() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_filters(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * What the chain's GroupCenter, FittedImputer, VIPSelector and
     * SRSelector items learned, in order, as JSON (`FittedPrep::to_json`).
     * @returns {string}
     */
    get prepSteps() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_prepSteps(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * `FeatureModeScaler.fiberCenters` of rows `x`: rows x fibers, row-major.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    fiberCenters(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_fiberCenters(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PoissonScaler.scaleFactors` of rows `x`.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    scaleFactors(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_scaleFactors(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `PQN.dilutionFactors` of rows `x`.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {Float64Array}
     */
    dilutionFactors(x, rows) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_dilutionFactors(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * PATworks `inverseTransform` of the one fitted step: `factors`
     * (PoissonScaler's RowFactors, PQN's dilution factors) and `centers`
     * (FeatureModeScaler's fiber centres, rows x `centers_cols`, row-major)
     * as given, `None` when not.
     * @param {Float64Array} y
     * @param {number} rows
     * @param {Float64Array | null | undefined} factors
     * @param {Float64Array | null | undefined} centers
     * @param {number} centers_cols
     * @returns {Float64Array}
     */
    inverseTransform(y, rows, factors, centers, centers_cols) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(y, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            var ptr1 = isLikeNone(factors) ? 0 : passArrayF64ToWasm0(factors, wasm.__wbindgen_export_0);
            var len1 = WASM_VECTOR_LEN;
            var ptr2 = isLikeNone(centers) ? 0 : passArrayF64ToWasm0(centers, wasm.__wbindgen_export_0);
            var len2 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_inverseTransform(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1, ptr2, len2, centers_cols);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v4 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v4;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `transform` with one group code per row (the fit's coding; empty for
     * none), for GroupCenter in Mode "within".
     * @param {Float64Array} x
     * @param {number} rows
     * @param {Uint32Array} groups
     * @returns {Float64Array}
     */
    transformGrouped(x, rows, groups) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(groups, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.supervisedpreprocessor_transformGrouped(retptr, this.__wbg_ptr, ptr0, len0, rows, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v3 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The PCA that these steps end in, as an exported model has it; undefined
     * where they end in another step.
     * @returns {PcaEstimator | undefined}
     */
    lastScores() {
        const ret = wasm.supervisedpreprocessor_lastScores(this.__wbg_ptr);
        return ret === 0 ? undefined : PcaEstimator.__wrap(ret);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The steps before that PCA, for `transform` and `portable`.
     * @returns {SupervisedPreprocessor | undefined}
     */
    beforeScores() {
        const ret = wasm.supervisedpreprocessor_beforeScores(this.__wbg_ptr);
        return ret === 0 ? undefined : SupervisedPreprocessor.__wrap(ret);
    }
    /**
     * @returns {number}
     */
    get outputColumns() {
        const ret = wasm.supervisedpreprocessor_outputColumns(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The axis of the outputs; undefined for a chain fitted without one and
     * where not every output has a value.
     * @returns {Float64Array | undefined}
     */
    get axis() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_axis(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            let v1;
            if (r0 !== 0) {
                v1 = getArrayF64FromWasm0(r0, r1).slice();
                wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            }
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The input column of every output; undefined after a step that
     * computes features (see `features`).
     * @returns {Uint32Array | undefined}
     */
    get kept() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_kept(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            let v1;
            if (r0 !== 0) {
                v1 = getArrayU32FromWasm0(r0, r1).slice();
                wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            }
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * `Preprocessor.first`.
     * @param {number} count
     * @returns {SupervisedPreprocessor}
     */
    first(count) {
        const ret = wasm.supervisedpreprocessor_first(this.__wbg_ptr, count);
        return SupervisedPreprocessor.__wrap(ret);
    }
    /**
     * `Preprocessor.notes`.
     * @returns {string}
     */
    get notes() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_notes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * `Preprocessor.learned`.
     * @returns {string}
     */
    get learned() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_learned(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * After a step that computes features, the outputs as JSON: name,
     * branch, column and axis (null where an output has none). Undefined
     * otherwise: `kept` says it all.
     * @returns {string | undefined}
     */
    get features() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_features(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            let v1;
            if (r0 !== 0) {
                v1 = getStringFromWasm0(r0, r1).slice();
                wasm.__wbindgen_export_1(r0, r1 * 1, 1);
            }
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The steps as the stages of an exported model (see
     * `preprocess::portable`); a step that cannot be exported is refused.
     * @returns {Float64Array}
     */
    portable() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.supervisedpreprocessor_portable(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * What every selector chose, those of branches at their place, as JSON:
     * kind, branch (null outside one), inputColumns (empty after a step that
     * computes features, where inputNames has the names; else null), support,
     * scores, selectedIntervals, bestComponents, details (CARS, MC-UVE and
     * SPA: their fitted properties; non-finite numbers as null, "Infinity"
     * or "-Infinity").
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_0);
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
            const ptr0 = passArrayF64ToWasm0(secondary, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(primary, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const ValidationOutFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_validationout_free(ptr >>> 0, 1));
/**
 * A packed result (layout: see the function that made it).
 */
export class ValidationOut {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(ValidationOut.prototype);
        obj.__wbg_ptr = ptr;
        ValidationOutFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ValidationOutFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_validationout_free(ptr, 0);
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
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 1, 1);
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
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}

const WhittakerFitFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_whittakerfit_free(ptr >>> 0, 1));
/**
 * A fitted WhittakerFilter, for the lambda it chooses (PATworks
 * `FittedLambda` and `selectLambda`): the members of `SmootherFit` that
 * `pw.fitStep` reads.
 */
export class WhittakerFit {

    static __wrap(ptr) {
        ptr = ptr >>> 0;
        const obj = Object.create(WhittakerFit.prototype);
        obj.__wbg_ptr = ptr;
        WhittakerFitFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WhittakerFitFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_whittakerfit_free(ptr, 0);
    }
    /**
     * `FittedLambda`: null when it is chosen for each spectrum.
     * @returns {string}
     */
    get properties() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.whittakerfit_properties(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {string} step_json
     * @param {Float64Array} x
     * @param {number} rows
     * @param {number} cols
     * @returns {WhittakerFit}
     */
    static fit(step_json, x, rows, cols) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(step_json, wasm.__wbindgen_export_0, wasm.__wbindgen_export_2);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len1 = WASM_VECTOR_LEN;
            wasm.whittakerfit_fit(retptr, ptr0, len0, ptr1, len1, rows, cols);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return WhittakerFit.__wrap(r0);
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
            wasm.whittakerfit_kept(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {string}
     */
    get step() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.whittakerfit_step(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * `selectLambda` as JSON: `Lambdas`, one per row, and `Criteria`, a list
     * per row with a value for each of `LambdaGrid`; none for a numeric Lambda.
     * @param {Float64Array} x
     * @param {number} rows
     * @returns {string}
     */
    details(x, rows) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.whittakerfit_details(retptr, this.__wbg_ptr, ptr0, len0, rows);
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
            wasm.__wbindgen_export_1(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get warnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.whittakerfit_warnings(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export_1(deferred1_0, deferred1_1, 1);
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
            const ptr0 = passArrayF64ToWasm0(x, wasm.__wbindgen_export_0);
            const len0 = WASM_VECTOR_LEN;
            wasm.whittakerfit_transform(retptr, this.__wbg_ptr, ptr0, len0, rows);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            var v2 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export_1(r0, r1 * 8, 8);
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
    imports.wbg.__wbg_call_42cdfde680f2c49b = function(arg0, arg1, arg2, arg3, arg4, arg5) {
        const ret = getObject(arg1).call(getObject(arg2), getArrayF64FromWasm0(arg3, arg4), arg5);
        const ptr1 = passArray8ToWasm0(ret, wasm.__wbindgen_export_0);
        const len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg_setrow_330da102a4bb9346 = function(arg0, arg1) {
        getObject(arg0).row = arg1;
    };
    imports.wbg.__wbindgen_copy_to_typed_array = function(arg0, arg1, arg2) {
        new Uint8Array(getObject(arg2).buffer, getObject(arg2).byteOffset, getObject(arg2).byteLength).set(getArrayU8FromWasm0(arg0, arg1));
    };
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
    cachedInt32ArrayMemory0 = null;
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
