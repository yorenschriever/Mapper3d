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
        maxBundlePoints: 50,
        retainedTracksPerLed: 10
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
            estimatedCount: 50,
            count: 50,
            decodedLeds: 50,
            missingDecodedIds: [],
            reconstructedLeds: 50,
            modelKind: "3d",
            medianErrorPx: 0.681,
            decodedTracklets: 73,
            retainedTracklets: 83,
            candidateTracklets: 84,
            totalTracklets: 1468,
            registeredViews: 81,
            timingsMs: { loading: 2897, tracking: 3056, preparing: 731, decoding: 865, reconstruction: 4793, total: 12342 }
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
            estimatedCount: 150,
            count: 150,
            decodedLeds: 150,
            missingDecodedIds: [],
            reconstructedLeds: 150,
            modelKind: "3d",
            medianErrorPx: 1.272,
            decodedTracklets: 641,
            retainedTracklets: 4000,
            candidateTracklets: 17254,
            totalTracklets: 103487,
            registeredViews: 300,
            timingsMs: { loading: 15440, tracking: 40538, preparing: 2699, decoding: 7746, reconstruction: 17726, total: 84149 }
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
            estimatedCount: 481,
            count: 481,
            decodedLeds: 470,
            missingDecodedIds: [271, 305, 306, 340, 375, 376, 410, 411, 445, 446, 480],
            reconstructedLeds: 470,
            modelKind: "3d",
            medianErrorPx: 0.505,
            decodedTracklets: 528,
            retainedTracklets: 650,
            candidateTracklets: 654,
            totalTracklets: 1024,
            registeredViews: 171,
            timingsMs: { loading: 10437, tracking: 18598, preparing: 1445, decoding: 4660, reconstruction: 8431, total: 43571 }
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
            estimatedCount: 550,
            count: 550,
            decodedLeds: 550,
            missingDecodedIds: [],
            reconstructedLeds: 547,
            modelKind: "3d",
            medianErrorPx: 1.113,
            decodedTracklets: 3045,
            retainedTracklets: 5500,
            candidateTracklets: 22207,
            totalTracklets: 216237,
            registeredViews: 911,
            timingsMs: { loading: 41948, tracking: 67872, preparing: 2111, decoding: 19093, reconstruction: 25705, total: 156730 }
        }
    },{
        name: "tree 1100 leds",
        filename: "regression/tree-1100.mp4",
        leds: 1100,
        lux: 100,
        ...defaultConditions,
        exposure: 1000/500, //ms
        fps: 60,
        results: {
            settings: { ...baselineSettings, maxRetainedTracks: 10000 },
            estimatedCount: 1100,
            count: 1100,
            decodedLeds: 1097,
            missingDecodedIds: [74, 342, 568],
            reconstructedLeds: 1085,
            modelKind: "3d",
            medianErrorPx: 1.557,
            decodedTracklets: 5015,
            retainedTracklets: 11000,
            candidateTracklets: 11494,
            totalTracklets: 188117,
            registeredViews: 459,
            timingsMs: { loading: 28115, tracking: 56986, preparing: 2252, decoding: 33030, reconstruction: 20083, total: 140466 }
        }
    }
]
