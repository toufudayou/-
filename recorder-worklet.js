class RecorderWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.isRecording = false;
    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.recording === 'boolean') {
        this.isRecording = event.data.recording;
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const channelData = input[0];
    let peak = 0;

    for (let i = 0; i < channelData.length; i++) {
      const abs = Math.abs(channelData[i]);
      if (abs > peak) peak = abs;
    }

    if (this.isRecording) {
      // 32-bit floatの生データをコピーして送信
      const chunk = new Float32Array(channelData);
      this.port.postMessage({ type: 'audio', chunk, peak }, [chunk.buffer]);
    } else {
      this.port.postMessage({ type: 'meter', peak });
    }

    return true;
  }
}

registerProcessor('recorder-worklet', RecorderWorkletProcessor);
// === END OF recorder-worklet.js ===
