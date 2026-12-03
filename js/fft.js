// 반지름-2 FFT (in-place). 크기는 2의 거듭제곱이어야 한다.
(function () {
  'use strict';
  const RP = (window.RP = window.RP || {});

  class FFT {
    constructor(n) {
      let levels = 0;
      while (1 << levels < n) levels++;
      if (1 << levels !== n) throw new Error('FFT 크기는 2의 거듭제곱이어야 합니다');
      this.n = n;
      this.cos = new Float64Array(n / 2);
      this.sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        this.cos[i] = Math.cos((2 * Math.PI * i) / n);
        this.sin[i] = Math.sin((2 * Math.PI * i) / n);
      }
      this.rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        let x = i;
        for (let j = 0; j < levels; j++) {
          r = (r << 1) | (x & 1);
          x >>>= 1;
        }
        this.rev[i] = r;
      }
    }

    transform(re, im) {
      const n = this.n;
      const rev = this.rev;
      const cos = this.cos;
      const sin = this.sin;
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2;
        const step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tre = re[l] * cos[k] + im[l] * sin[k];
            const tim = -re[l] * sin[k] + im[l] * cos[k];
            re[l] = re[j] - tre;
            im[l] = im[j] - tim;
            re[j] += tre;
            im[j] += tim;
          }
        }
      }
    }
  }

  RP.FFT = FFT;
})();
