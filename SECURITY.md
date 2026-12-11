# Security boundaries

Framesill binds to loopback and expects the exact local Host header. File-changing requests also require the editor's same-origin request header and Origin. Uploaded content stays in the workspace. The server exposes fixed application pages, checked proxies, and a verified export. It does not expose source uploads or arbitrary filesystem paths.

Uploads are bounded and accepted only as checked local picture containers. FFmpeg receives argument arrays and fixed demuxer names. Remote input protocols and MOV external data references are disabled. Decode limits cover image dimensions, frame count, process memory allocations, evidence output size, and runtime. The program uses one active media operation per workspace and one FFmpeg worker per pipeline component. Keep FFmpeg updated and use media from sources you trust because codec parsing runs locally under your OS account.

Use a dedicated workspace you control. It has one server lock and fixed source and render slots. Its files are ordinary local files rather than encrypted storage. Files touched by unrelated processes are outside the workspace's trust boundary. Unlinking a source removes only the workspace's copy.

Report issues privately through the repository's GitHub vulnerability reporting when available. Use short synthetic files and exclude proprietary footage and sensitive paths.
