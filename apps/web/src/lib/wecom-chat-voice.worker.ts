// The pinned encoder ships a self-contained OpenCORE AMR-NB worker entry.
// Load it as a same-origin worker so its CPU and memory can be released after each clip.
const initializeCodec: () => void = require("benz-amr-recorder/src/amrnb.js");
initializeCodec();
export {};
