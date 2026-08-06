@echo off
cd /d D:\HBuilderProjects\web3D
python -u vendors\openSplat\train_pipeline.py --images_dir vendors\openSplat\validation\datasets\banana\banana\images --uid banana_verify --output_dir models\opensplat --iters 800 > models\opensplat\_banana_verify.log 2>&1
echo EXIT_CODE=%ERRORLEVEL% >> models\opensplat\_banana_verify.log
