# TODOs

- increase led brightness and decrease default exposure time -> changed it from 32 to 64, still need to test at night and bright sunlight -> changed to 128
- re enable live guidance from stash. 
- live guidance improvement: better detect total & detected count. progress bar
- live guidance improvement: always enable motion
- live guidance improvement: better hints based on imu
- live guidance improvement: show green check when ready to stop
- live guidance improvement: remove 'film the lights from several sides' message 
- experiment with 2x symbol rate. test with live guidance to see if it works more conveniently
- progress bar: recalibration based on real measurements, and more granular steps
- export hpp: pixelmap type & interpolate missing leds
- clean up test cases: algorithm vs ui
- clean up test cases: create regression tests from set of videos
- consider putting camera controls behind a menu toggle. they don't need change anymore? (make the error message about manual mode/exposure come back) 
- deploy to a public site
- documentation: write from user perspective & make it (also) work with latest esp idf version

# DONE
- fix white balance at 5000k or 6000k
- test 2d fallback
- debug mode: export intermediate tests, ie spot detection sceenshots etc (is this useful? maybe just improve live guidance)
- when starting capture in exposure compensation mode it gives an error