import { fileResolver } from "../files/resolver.ts";

// Deterministic mock FileTransport for scrollLab so `gooko://files/<id>` images decode instantaneously in Chromium.
const LAB_IMG_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="steelblue"/><text x="40" y="80" fill="white" font-size="36">Lab Image</text></svg>',
)}`;
fileResolver.setTransport({
  fileUrl: () => LAB_IMG_SVG,
  fsUrl: () => LAB_IMG_SVG,
  conversationFilesUrl: () => "",
});
