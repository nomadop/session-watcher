package lingo;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;

/**
 * The JVM side of the compile script's comparison: one line of standard input per sample (the document count, then each
 * document in Base64, tab separated), one line of JSON per sample out. It reshapes `LingoCore`'s answer and nothing else.
 */
public final class JvmAdapter {
  private JvmAdapter() {}

  private static String json(String s) {
    StringBuilder out = new StringBuilder("\"");
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"' || c == '\\') out.append('\\').append(c);
      else if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
      else out.append(c);
    }
    return out.append('"').toString();
  }

  public static void main(String[] args) throws Exception {
    PrintStream out = new PrintStream(System.out, false, StandardCharsets.UTF_8);
    try (BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
      for (String line; (line = in.readLine()) != null;) {
        String[] fields = line.split("\t", -1);
        String[] documents = new String[Integer.parseInt(fields[0])];
        for (int i = 0; i < documents.length; i++) {
          documents[i] = new String(Base64.getDecoder().decode(fields[i + 1]), StandardCharsets.UTF_8);
        }
        List<LingoCore.Cluster> clusters = LingoCore.cluster(documents);
        StringBuilder row = new StringBuilder("[");
        for (int i = 0; i < clusters.size(); i++) {
          LingoCore.Cluster c = clusters.get(i);
          if (i > 0) row.append(',');
          row.append("{\"label\":").append(json(c.label())).append(",\"members\":[");
          for (int j = 0; j < c.members().length; j++) row.append(j > 0 ? "," : "").append(c.members()[j]);
          row.append("]}");
        }
        out.println(row.append(']'));
      }
    }
    out.flush();
  }
}
