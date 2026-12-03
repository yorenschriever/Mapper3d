const defaultConditions = {
        symbolRate: 60, //ms per color slot
        fps: 30,
        exposure: 1000/350, //ms
        iso: 100,
        whiteBalance: 6000, //K
        ledBrightness: 128 // 0-255
}

const baselineSettings = {
        maxSpotsPerFrame: 1000,
        maxRetainedTracks: 4000,
        spotSeparation: 5,
        minSpotContrast: 40,
        maxBundlePoints: 50
}

export default [
    {
        name: "Square panel indoor light",
        filename: "regression/panel-indoor.mp4",
        leds: 50,
        lux: 50,
        ...defaultConditions,
        results: {
            settings: baselineSettings,
            count: 50,
            decodedLeds: 50,
            missingDecodedIds: [],
            reconstructedLeds: 50,
            modelKind: "3d",
            medianErrorPx: 0.677,
            decodedTracklets: 73,
            retainedTracklets: 83,
            candidateTracklets: 84,
            totalTracklets: 1468,
            registeredViews: 160,
            timingsMs: { loading: 2891, tracking: 3087, preparing: 40, decoding: 897, reconstruction: 8498, total: 15413 }
        }
    },{
        name: "spiral indoor light",
        filename: "regression/spiral-indoor.mp4",
        leds: 150,
        lux: 50,
        ...defaultConditions,
        fps: 60,
        results: {
            settings: baselineSettings,
            count: 150,
            decodedLeds: 150,
            missingDecodedIds: [],
            reconstructedLeds: 150,
            modelKind: "3d",
            medianErrorPx: 1.365,
            decodedTracklets: 1192,
            retainedTracklets: 4000,
            candidateTracklets: 17254,
            totalTracklets: 103487,
            registeredViews: 598,
            timingsMs: { loading: 15317, tracking: 28863, preparing: 918, decoding: 21067, reconstruction: 56387, total: 122553 }
        }
},{
        name: "ledster indoor light",
        filename: "regression/ledster-indoor.mp4",
        leds: 481,
        lux: 50,
        ...defaultConditions,
        exposure: 1000/1000, //ms
        fps: 60,
        results: {
            settings: baselineSettings,
            count: 481,
            decodedLeds: 470,
            missingDecodedIds: [271, 305, 306, 340, 375, 376, 410, 411, 445, 446, 480],
            reconstructedLeds: 470,
            modelKind: "3d",
            medianErrorPx: 0.508,
            decodedTracklets: 532,
            retainedTracklets: 650,
            candidateTracklets: 654,
            totalTracklets: 1024,
            registeredViews: 341,
            timingsMs: { loading: 8129, tracking: 18717, preparing: 562, decoding: 4918, reconstruction: 27441, total: 59768 }
        }
    },{
        name: "tree indoor light",
        filename: "regression/tree-indoor.mp4",
        leds: 550, 
        lux: 100,
        ...defaultConditions,
        exposure: 1000/500, //ms
        fps: 60,
        results: {
            settings: baselineSettings,
            count: 550,
            decodedLeds: 549,
            missingDecodedIds: [88],
            reconstructedLeds: 546,
            modelKind: "3d",
            medianErrorPx: 1.102,
            decodedTracklets: 2709,
            retainedTracklets: 4000,
            candidateTracklets: 22207,
            totalTracklets: 216237,
            registeredViews: 1761,
            timingsMs: { loading: 33321, tracking: 60349, preparing: 1177, decoding: 20237, reconstruction: 132491, total: 247575 }
        }
    }
]