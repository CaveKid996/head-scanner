# Head Scanner

A small private iPhone/iPad app for scanning the kids' heads into 3D models for Blender.

It uses Apple's Object Capture (RealityKit): LiDAR guides the capture while the camera takes ~60–120 photos as you
walk round, then the phone builds a textured, real-scale 3D model on the device.
Nothing is uploaded anywhere.

## What you need

- An iPhone 12 Pro or later Pro model, or an iPad Pro with LiDAR, on iOS 17 or later.
- A free Apple ID.
- To install from a Windows PC: [Sideloadly](https://sideloadly.io) and Apple's iTunes (the non-Microsoft-Store version) or Apple Devices app.

## Getting the app onto the phone (Windows)

1. On GitHub open **Actions › Build app**, pick the latest green run and download **HeadScanner-ipa**. Unzip it to get `HeadScanner.ipa`.
2. Plug the phone into the PC and trust the computer on the phone.
3. Open Sideloadly, drag `HeadScanner.ipa` in, enter your Apple ID and press **Start**.
4. On the phone: **Settings › General › VPN & Device Management**, tap your Apple ID and **Trust**.
5. Turn on **Settings › Privacy & Security › Developer Mode** if iOS asks, and restart.

With a free Apple ID the app stops opening after 7 days. Re-run Sideloadly to refresh it (your scans are kept).
A paid Apple Developer account makes that a year. With a Mac you can instead run `brew install xcodegen && xcodegen`
and open `HeadScanner.xcodeproj` in Xcode.

## Scanning

1. Tap the camera button, type the child's name.
2. Sit them on a stool in bright, even light, hair tidy, no hat or glasses.
3. Point the dot at the head and tap **Continue**, then size the box to the head and top of the shoulders and tap **Start scanning**.
4. Walk slowly all the way round at eye level until the ring fills. Tap **Another pass** and go round again from higher up to get the top of the head.
5. Tap **Finish**. The model builds on the phone (a few minutes; keep the app open).

## Getting the model into Blender

Share the `.usdz` (AirDrop, OneDrive, email to yourself) or copy it from the Files app
(**On My iPhone › Head Scanner › Scans**). In Blender: **File › Import › Universal Scene Description (.usd*)**.
The model is in metres at real size, with its photo texture. An `.obj` copy is also saved.
The scan result shows approximate X/Y/Z model bounds in centimetres. These are not anatomical measurements and
may include hair, shoulders, or scan artifacts; the app does not calculate head circumference or ear-to-ear distance.

Tip: kids move. If the face smears, do a quicker single pass at eye level, or scan while they watch something on a screen.

## Web version (no install)

`docs/` holds a browser version that runs in Safari on any iPhone, no LiDAR needed, to compare with the app.
It uses the camera with Google's MediaPipe Face Landmarker running on the phone (the tracker, its model and
three.js are all served from this repo, so the page talks to no other site and uploads nothing).

1. Open the page, type a name, pick the back camera (scanning someone else) or front camera, tap **Start scan**.
2. Follow the circles: hold still facing the camera, turn slowly right only while both eyes stay visible, repeat on the left,
   then tilt the chin up and down to show the top of the head. Each circle fills when a photo is taken (8 in all).
   Capture waits for a stable, centred face and selects the sharpest frame from a short live-frame window.
3. Spin the result with a finger, then **Save GLB** (Blender: File › Import › glTF 2.0) or **Save ZIP**
   (GLB, OBJ + MTL + texture, every photo, the landmarks and the measurements).

There is also **Build from photos instead**, which takes front and side photos from the camera roll.

Limits: the model is the detailed 468-point MediaPipe face mesh only; it does not include the skull, ears, back of
the head, or hair.
Size comes from the iris (about 11.7 mm across), so it can be off by 5–10%; entering a measured pupil
distance under **Fix the size** corrects it.
Forehead-side, temple, and jaw widths are estimated between face landmarks and should be treated as approximate;
they are not head circumference, ear-to-ear distance, or full-head measurements. Those require depth data for
the skull and ears, which the browser scanner cannot access.

## Object photo capture

Choose **Capture object photos** to collect an on-device set of overlapping images in three guided passes:
eye-level, above, and below. Keep the object fixed while moving around it; the app exports the photos and
capture metadata in a ZIP for use with a separate photogrammetry tool. It does not reconstruct object meshes itself.

Hosting: GitHub Pages, from the `docs/` folder (Settings › Pages › Deploy from a branch).
