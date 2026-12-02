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
        maxRetainedTracks: 2000,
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
            missingDecodedIds: Array.from({ length: 100 }, (_, id) => id + 50),
            reconstructedLeds: 50,
            modelKind: "3d",
            medianErrorPx: 0.677,
            decodedTracklets: 73,
            retainedTracklets: 83,
            candidateTracklets: 84,
            totalTracklets: 1468,
            registeredViews: 160,
            timingsMs: { loading: 2974, tracking: 3399, preparing: 41, decoding: 1473, reconstruction: 15643, total: 23530 }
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
            medianErrorPx: 1.308,
            decodedTracklets: 826,
            retainedTracklets: 2000,
            candidateTracklets: 17254,
            totalTracklets: 103487,
            registeredViews: 598,
            timingsMs: { loading: 15616, tracking: 31581, preparing: 611, decoding: 52203, reconstruction: 105831, total: 205843 }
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
            timingsMs: { loading: 8270, tracking: 20418, preparing: 519, decoding: 13651, reconstruction: 48623, total: 91480 }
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
            settings: { ...baselineSettings, maxRetainedTracks: 4000 },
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
            timingsMs: { loading: 36580, tracking: 64914, preparing: 1121, decoding: 19009, reconstruction: 281466, total: 403090 }
        }
    }
]