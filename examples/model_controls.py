"""在网页开启 AI 接收后运行 python examples/model_controls.py，演示结束恢复原先的设置。"""

import time

from yumi_voice_stage import YumiClient, YumiError


def main() -> None:
    client = YumiClient()
    model = client.model()
    print(f"{model['name']} · {len(model['parameters'])} 个参数，{len(model['parts'])} 个部件")
    print("造型和表情", "、".join(model["expressions"]))
    print("动作", "、".join(model["motions"]))
    print("头部左右旋转", model["parameters"]["ParamAngleX"])

    if not {"短发1", "星星眼", "漂浮小狗"} <= model["expressions"].keys() or "wave" not in model["motions"]:
        raise YumiError("缺少预设或动作，请先运行 npm run prepare:assets 并刷新舞台")

    previous = client.state()
    try:
        client.control(
            reset=True,
            transform={"x": 0.11, "y": 0.03, "scale": 0.9, "rotation": 8},
            expressions={"短发1": True, "星星眼": True, "漂浮小狗": True},
            emotion="happy",
            motion="wave",
            transitionMs=450,
        )
        time.sleep(4.6)
        client.control(
            transform={"x": -0.08, "scale": 1.06, "rotation": -5},
            expressions={"星星眼": False},
            parts={"hat": 0},
            parameters={"ParamEyeOpenL": 0, "ParamAngleX": 12},
            transitionMs=240,
        )
        time.sleep(1.1)
        # 右眼、口型和身体始终由自动驱动控制。现在单独交还左眼。
        client.control(parameters={"ParamEyeOpenL": None}, transitionMs=150)
        time.sleep(1)
        print("仍在接管", client.state()["overrides"])
    finally:
        active = previous["motion"]
        client.control(
            reset=True,
            transform=previous["transform"],
            emotion=previous["emotion"],
            intensity=previous["intensity"],
            expressions=previous["expressions"] or None,
            parameters=previous["overrides"]["parameters"] or None,
            parts=previous["overrides"]["parts"] or None,
            motion=(
                {"name": active["name"], "loop": True, "speed": active["speed"]}
                if active and active["loop"] else None
            ),
            transitionMs=300,
        )


if __name__ == "__main__":
    try:
        main()
    except YumiError as exc:
        raise SystemExit(str(exc)) from exc
