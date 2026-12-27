//! MATLAB's `RandStream('mt19937ar', 'Seed', s)`: the Mersenne Twister of
//! Matsumoto and Nishimura (1998), `init_genrand` seeding, and `rand` as
//! `genrand_res53` (53-bit doubles from two 32-bit outputs). MATLAB maps seed
//! 0 to the reference default 5489, so `rng default; rand` gives
//! 0.8147236863931789, as NumPy's `RandomState(5489).random_sample()`.
//!
//! `randi(imax)` is `ceil(imax * rand)`, which reproduces MATLAB's
//! documented `rng default; randi(10, 1, 5)` = `9 10 2 10 7`. Used for the
//! batch bootstrap of `regressionStatistics`, whose upstream test resamples
//! by hand with the same stream.

const N: usize = 624;
const M: usize = 397;

#[derive(Clone)]
pub struct Mt19937 {
    state: [u32; N],
    index: usize,
}

impl Mt19937 {
    /// The stream MATLAB creates for `Seed` (0 means 5489).
    pub fn matlab(seed: u32) -> Self {
        Self::init_genrand(if seed == 0 { 5489 } else { seed })
    }

    /// Reference `init_genrand`.
    pub fn init_genrand(seed: u32) -> Self {
        let mut state = [0u32; N];
        state[0] = seed;
        for i in 1..N {
            let prev = state[i - 1];
            state[i] = 1812433253u32
                .wrapping_mul(prev ^ (prev >> 30))
                .wrapping_add(i as u32);
        }
        Self { state, index: N }
    }

    /// Reference `init_by_array`: a stream from several numbers, as NumPy's
    /// `RandomState([a, b])`. For streams that belong together (a seed and the
    /// number of a tree), where neighbouring seeds of `init_genrand` would give
    /// two runs the same streams in other places.
    pub fn init_by_array(key: &[u32]) -> Self {
        let mut state = Self::init_genrand(19650218).state;
        let mix = |word: u32| word ^ (word >> 30);
        let (mut i, mut j) = (1, 0);
        for _ in 0..N.max(key.len()) {
            state[i] = (state[i] ^ mix(state[i - 1]).wrapping_mul(1664525))
                .wrapping_add(key[j])
                .wrapping_add(j as u32);
            i += 1;
            j = (j + 1) % key.len();
            if i >= N {
                state[0] = state[N - 1];
                i = 1;
            }
        }
        for _ in 0..N - 1 {
            state[i] =
                (state[i] ^ mix(state[i - 1]).wrapping_mul(1566083941)).wrapping_sub(i as u32);
            i += 1;
            if i >= N {
                state[0] = state[N - 1];
                i = 1;
            }
        }
        state[0] = 0x8000_0000;
        Self { state, index: N }
    }

    /// Reference `genrand_int32`.
    pub fn next_u32(&mut self) -> u32 {
        const UPPER: u32 = 0x8000_0000;
        const LOWER: u32 = 0x7fff_ffff;
        const MATRIX_A: u32 = 0x9908_b0df;
        if self.index >= N {
            for k in 0..N {
                let y = (self.state[k] & UPPER) | (self.state[(k + 1) % N] & LOWER);
                let mag = if y & 1 == 1 { MATRIX_A } else { 0 };
                self.state[k] = self.state[(k + M) % N] ^ (y >> 1) ^ mag;
            }
            self.index = 0;
        }
        let mut y = self.state[self.index];
        self.index += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c_5680;
        y ^= (y << 15) & 0xefc6_0000;
        y ^ (y >> 18)
    }

    /// `rand`: reference `genrand_res53`, in [0, 1).
    pub fn rand(&mut self) -> f64 {
        let a = (self.next_u32() >> 5) as f64;
        let b = (self.next_u32() >> 6) as f64;
        (a * 67108864.0 + b) / 9007199254740992.0
    }

    /// `randi(imax)`: an integer in 1..=imax.
    pub fn randi(&mut self, imax: usize) -> usize {
        ((self.rand() * imax as f64).ceil() as usize).clamp(1, imax)
    }
}

// ---- augmentation (patworks.augmentation.internal.RandomState): the
// stream's state, so that a stream can live outside WebAssembly memory.
impl Mt19937 {
    /// Words of [`Mt19937::state_words`]: the 624 state words, then the
    /// position of the next output (624 when the block must be refilled).
    pub const STATE_WORDS: usize = N + 1;

    /// The generator state: 624 words and the position.
    pub fn state_words(&self) -> Vec<u32> {
        let mut words = self.state.to_vec();
        words.push(self.index as u32);
        words
    }

    /// A stream from [`Mt19937::state_words`]; `None` unless there are
    /// exactly 625 words and the position is at most 624.
    pub fn from_state_words(words: &[u32]) -> Option<Self> {
        if words.len() != N + 1 || words[N] as usize > N {
            return None;
        }
        let mut state = [0u32; N];
        state.copy_from_slice(&words[..N]);
        Some(Self {
            state,
            index: words[N] as usize,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_matlab_default_stream() {
        // rng default; rand(1, 5) (NumPy RandomState(5489) gives the same bits).
        let mut s = Mt19937::matlab(0);
        let expected = [
            0.8147236863931789,
            0.9057919370756192,
            0.12698681629350606,
            0.9133758561390194,
            0.6323592462254095,
        ];
        for e in expected {
            assert_eq!(s.rand(), e);
        }
        // rng default; randi(10, 1, 5) in MATLAB's documentation.
        let mut s = Mt19937::matlab(0);
        let draws: Vec<usize> = (0..5).map(|_| s.randi(10)).collect();
        assert_eq!(draws, [9, 10, 2, 10, 7]);
        // rng(1); rand
        assert_eq!(Mt19937::matlab(1).rand(), 0.417022004702574);
    }

    #[test]
    fn started_from_several_numbers_it_gives_the_reference_output() {
        // The first numbers of mt19937ar.out, which comes with the reference implementation.
        let mut s = Mt19937::init_by_array(&[0x123, 0x234, 0x345, 0x456]);
        let expected = [1067595299, 955945823, 477289528, 4107218783, 4228976476];
        assert_eq!(expected.map(|_| s.next_u32()), expected);
    }
}
