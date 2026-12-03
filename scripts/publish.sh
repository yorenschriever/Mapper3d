rm -r ../yorenschriever.github.io/pixelmapper3d
cp -r web ../yorenschriever.github.io/pixelmapper3d
cp -r docs ../yorenschriever.github.io/pixelmapper3d/docs
cd ../yorenschriever.github.io/pixelmapper3d
git add *
git commit -m "publish pixelmapper3d"
git push
cd -