package lingo;

import java.util.List;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSExport;
import org.teavm.jso.JSObject;
import org.teavm.jso.core.JSArray;
import org.teavm.jso.core.JSNumber;
import org.teavm.jso.core.JSString;

/** The JS face of `LingoCore`: `cluster(documents)` as an array of `{ label, members }`; nothing but the reshaping is done here. */
public final class TeaVmExport {
  private TeaVmExport() {}

  public static void main(String[] args) {}

  @JSBody(params = {"label", "members"}, script = "return { label: label, members: members };")
  private static native JSObject cluster(JSString label, JSArray<JSNumber> members);

  @JSExport
  public static JSArray<JSObject> cluster(JSArray<JSString> documents) {
    String[] texts = new String[documents.getLength()];
    for (int i = 0; i < texts.length; i++) texts[i] = documents.get(i).stringValue();
    List<LingoCore.Cluster> clusters = LingoCore.cluster(texts);
    JSArray<JSObject> out = new JSArray<>();
    for (LingoCore.Cluster c : clusters) {
      JSArray<JSNumber> members = new JSArray<>();
      for (int m : c.members()) members.push(JSNumber.valueOf(m));
      out.push(cluster(JSString.valueOf(c.label()), members));
    }
    return out;
  }
}
